export const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB input limit
export const MAX_PHOTO_DATA_URL_LENGTH = 450_000; // ~330 KB base64 output cap

export function isValidPhotoUrl(value) {
  if (value === '' || value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  if (value.length > MAX_PHOTO_DATA_URL_LENGTH) return false;
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(value)) {
    return true;
  }
  if (/^(https?:\/\/|\/)[^\s"'<>]+$/i.test(value)) {
    return true;
  }
  return false;
}

const loadImageElement = (file) =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode this image file. Choose a JPG, PNG, or WebP photo.'));
    };
    img.src = objectUrl;
  });

/**
 * Center-crops an uploaded image into a crisp square avatar data URL (default 256x256 JPEG).
 */
export async function processProfileImageFile(file, { size = 256, quality = 0.85 } = {}) {
  if (!file) throw new Error('No image file selected.');
  if (!String(file.type || '').startsWith('image/')) {
    throw new Error('Please choose an image file (JPG, PNG, or WebP).');
  }
  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error('Image is too large (maximum 15 MB).');
  }

  const img = await loadImageElement(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error('Invalid image dimensions.');
  }

  const cropSide = Math.min(srcW, srcH);
  const sx = Math.floor((srcW - cropSide) / 2);
  const sy = Math.floor((srcH - cropSide) / 2);
  const targetSide = Math.min(size, cropSide);

  const canvas = document.createElement('canvas');
  canvas.width = targetSide;
  canvas.height = targetSide;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetSide, targetSide);
  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, targetSide, targetSide);

  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  if (dataUrl.length > MAX_PHOTO_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.68);
  }
  return dataUrl;
}
