/**
 * 云函数 uploadDishImage —— 后厨菜品图片上传（服务端权限，绕开客户端存储桶 RLS）
 *
 * 入参：
 *   { base64: string, ext?: 'jpg'|'jpeg'|'png'|'webp'|'gif', bucket?: string }
 *   客户端先压缩图片并转成 base64，再调用本函数；函数用 wx-server-sdk 服务端权限
 *   调用 cloud.uploadFile 写入云存储，返回 fileID。
 *
 * 返回：
 *   成功：{ ok: true, code: 0, data: { fileID, cloudPath, source: 'storage', size } }
 *   失败：{ ok: false, code: -1, errCode, errMsg, message, rawErrCode?, rawErrMsg? }
 *         失败时客户端会自动改用压缩 base64 或本地可用路径写入菜品记录，不阻断录菜。
 *
 * 可选安全加固：云函数环境变量配置 KITCHEN_OPENIDS=openid1,openid2（爸爸、妈妈 openid），
 * 与 updateOrderStatus 保持一致；未配置时不限制（便于开发联调）。
 */
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const ALLOWED_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif']
const MAX_IMAGE_BYTES = 3 * 1024 * 1024 // 客户端会先压缩，这里只做最终保护

function success(data) {
  return { ok: true, code: 0, data }
}

function failure(errCode, errMsg, extra) {
  return Object.assign(
    {
      ok: false,
      code: -1,
      errCode,
      errMsg,
      message: errMsg,
    },
    extra || {}
  )
}

function rawErrorInfo(err) {
  const errMsg = err && err.errMsg !== undefined
    ? String(err.errMsg)
    : String((err && err.message) || err || '')
  const errCode = err && err.errCode !== undefined
    ? err.errCode
    : (err && err.code !== undefined ? err.code : '')
  return {
    errMsg,
    errCode,
    message: err && err.message ? String(err.message) : '',
  }
}

function normalizeId(value) {
  return String(value == null ? '' : value).trim()
}

function normalizeExt(value, mime) {
  let ext = normalizeId(value).toLowerCase().replace(/^\./, '')
  if (ALLOWED_EXT.indexOf(ext) === -1) {
    const lowerMime = normalizeId(mime).toLowerCase()
    if (/png/.test(lowerMime)) ext = 'png'
    else if (/webp/.test(lowerMime)) ext = 'webp'
    else if (/gif/.test(lowerMime)) ext = 'gif'
    else ext = 'jpg'
  }
  return ext
}

function normalizeBucket(value) {
  const bucket = normalizeId(value)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (!bucket || /\.\./.test(bucket) || bucket.indexOf('/') !== -1) return 'dishes'
  return bucket
}

/** 可选调用者白名单：与 updateOrderStatus 共用 KITCHEN_OPENIDS */
function checkCaller() {
  const allowed = String(process.env.KITCHEN_OPENIDS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (!allowed.length) return null

  let openid = ''
  try {
    const ctx = cloud.getWXContext()
    openid = ctx && ctx.OPENID ? String(ctx.OPENID) : ''
  } catch (err) {
    openid = ''
  }
  if (!openid || allowed.indexOf(openid) === -1) {
    console.warn('[uploadDishImage] 调用者不在后厨 openid 白名单内', {
      hasOpenid: Boolean(openid),
      allowCount: allowed.length,
    })
    return failure('FORBIDDEN', '没有操作权限，请确认是爸爸/妈妈本人微信')
  }
  return null
}

function decodeBase64Image(rawValue) {
  let raw = String(rawValue == null ? '' : rawValue).trim()
  const dataUriMatch = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.*)$/.exec(raw)
  if (dataUriMatch) raw = dataUriMatch[1]
  raw = raw.replace(/\s+/g, '')
  if (!raw) return { error: 'INVALID_IMAGE_DATA' }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { error: 'INVALID_IMAGE_DATA' }
  let buffer = null
  try {
    buffer = Buffer.from(raw, 'base64')
  } catch (err) {
    buffer = null
  }
  if (!buffer || !buffer.length) return { error: 'INVALID_IMAGE_DATA' }
  if (buffer.length > MAX_IMAGE_BYTES) return { error: 'IMAGE_TOO_LARGE', size: buffer.length }
  return { buffer, size: buffer.length }
}

exports.main = async (event) => {
  const payload = event && typeof event === 'object' ? event : {}

  try {
    const denied = checkCaller()
    if (denied) return denied

    const decoded = decodeBase64Image(payload.base64 || payload.dataUri)
    if (decoded.error === 'INVALID_IMAGE_DATA') {
      return failure('INVALID_IMAGE_DATA', '没有收到有效的图片数据')
    }
    if (decoded.error === 'IMAGE_TOO_LARGE') {
      return failure('IMAGE_TOO_LARGE', '图片太大啦，请压缩后再试', { size: decoded.size })
    }

    const ext = normalizeExt(payload.ext, payload.mime)
    const bucket = normalizeBucket(payload.bucket)
    // cloudPath 与客户端保持一致：带桶名前缀 dishes/<时间戳>_<随机数>.<扩展名>
    const cloudPath = `${bucket}/${Date.now()}_${Math.floor(Math.random() * 100000)}.${ext}`

    console.log('[uploadDishImage] 云函数开始上传', {
      cloudPath,
      bucket,
      ext,
      size: decoded.size,
    })

    let res = null
    try {
      res = await cloud.uploadFile({
        cloudPath,
        fileContent: decoded.buffer,
      })
    } catch (err) {
      const info = rawErrorInfo(err)
      console.warn('[uploadDishImage] 服务端写入云存储失败，将由客户端使用压缩 base64 / 本地路径兜底', {
        cloudPath,
        bucket,
        size: decoded.size,
        errCode: info.errCode,
        errMsg: info.errMsg,
        message: info.message,
      })
      return failure('STORAGE_UPLOAD_FAILED', '服务端上传云存储失败', {
        rawErrCode: info.errCode,
        rawErrMsg: info.errMsg,
      })
    }

    if (!res || !res.fileID) {
      console.warn('[uploadDishImage] 服务端上传返回缺少 fileID', {
        cloudPath,
        bucket,
        statusCode: res && res.statusCode,
      })
      return failure('UPLOAD_NO_FILE_ID', '服务端上传未返回 fileID')
    }

    console.log('[uploadDishImage] 云函数上传成功', {
      cloudPath,
      fileID: res.fileID,
      size: decoded.size,
    })
    return success({
      fileID: res.fileID,
      cloudPath,
      source: 'storage',
      size: decoded.size,
    })
  } catch (err) {
    const info = rawErrorInfo(err)
    console.error('[uploadDishImage] 未捕获异常', {
      errCode: info.errCode,
      errMsg: info.errMsg,
      message: info.message,
    })
    return failure('INTERNAL_ERROR', '图片上传服务开小差了，请稍后再试')
  }
}
