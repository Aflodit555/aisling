import type { ImageInput } from '@aisling/core'

const ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp']
const MAX_BYTES = 10 * 1024 * 1024

/** A validated image plus a local preview URL. */
export interface SelectedImage extends ImageInput {
  previewUrl: string
}

/** Returns an error string when the file is not an allowed, non-empty, bounded image. */
export function validateImageFile(file: File): string | undefined {
  if (!ALLOWED_MIME.includes(file.type))
    return 'Unsupported image type. Use PNG, JPEG, or WebP.'
  if (file.size === 0)
    return 'The image is empty.'
  if (file.size > MAX_BYTES)
    return 'The image is too large (max 10 MB).'
  return undefined
}

/** Reads a picked image into an `ImageInput` plus a preview URL. */
export async function readImageFile(file: File): Promise<SelectedImage> {
  return {
    data: await file.arrayBuffer(),
    mimeType: file.type || 'image/png',
    previewUrl: URL.createObjectURL(file),
  }
}

function geometry(image: ImageInput): [number, number] | undefined {
  const v = new DataView(image.data)
  if (v.byteLength < 24) return
  if (image.mimeType === 'image/png' && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a
    && v.getUint32(12) === 0x49484452) return [v.getUint32(16), v.getUint32(20)]
  if (image.mimeType === 'image/jpeg' && v.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 <= v.byteLength;) {
      if (v.getUint8(i++) !== 0xff) return
      while (i < v.byteLength && v.getUint8(i) === 0xff) i++
      if (i + 8 > v.byteLength) return
      const marker = v.getUint8(i++)
      const length = v.getUint16(i)
      if (marker === 0xda || length < 2 || i + length > v.byteLength) return
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8)
        return [v.getUint16(i + 5), v.getUint16(i + 3)]
      i += length
    }
  }
  if (image.mimeType === 'image/webp' && v.byteLength >= 30 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250) {
    const chunk = v.getUint32(12)
    if (chunk === 0x56503858) {
      const uint24 = (i: number) => v.getUint8(i) + 256 * v.getUint8(i + 1) + 65536 * v.getUint8(i + 2)
      return [uint24(24) + 1, uint24(27) + 1]
    }
    if (chunk === 0x5650384c && v.getUint8(20) === 0x2f) {
      const bits = v.getUint32(21, true)
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
    }
    if (chunk === 0x56503820 && v.getUint8(23) === 0x9d && v.getUint16(24) === 0x012a)
      return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff]
  }
}

/** Decode within a pixel bound before using a file on either route. */
export async function prepareUpload(image: ImageInput, direct: boolean, signal: AbortSignal): Promise<ImageInput> {
  if (image.data.byteLength > MAX_BYTES) throw new Error('The image is too large (max 10 MB).')
  const size = geometry(image)
  if (!size || size.some(n => n < 1 || n > 8192) || size[0] * size[1] > 25_000_000)
    throw new Error('The image format or dimensions are unsupported.')
  signal.throwIfAborted()
  const bitmap = await createImageBitmap(new Blob([image.data], { type: image.mimeType }))
  try {
    signal.throwIfAborted()
    if (bitmap.width * bitmap.height !== size[0] * size[1]) throw new Error('The image dimensions could not be verified.')
    if (!direct || (image.mimeType !== 'image/webp' && image.data.byteLength <= 400_000 && Math.max(...size) <= 1600)) return image
    const canvas = document.createElement('canvas')
    try {
      let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
      for (let attempt = 0; attempt < 5; attempt++, scale *= .7) {
        canvas.width = Math.max(1, Math.floor(bitmap.width * scale))
        canvas.height = Math.max(1, Math.floor(bitmap.height * scale))
        const ctx = canvas.getContext('2d', { alpha: false })
        if (!ctx) break
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .86))
        signal.throwIfAborted()
        if (blob?.type === 'image/jpeg' && blob.size <= 400_000) return { data: await blob.arrayBuffer(), mimeType: blob.type }
      }
    } finally { canvas.width = canvas.height = 0 }
    throw new Error('The image could not be prepared for this chat route.')
  } finally { bitmap.close() }
}
