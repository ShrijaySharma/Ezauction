/**
 * Shrinks oversized browser-decodable images to compact WebP (or JPEG fallback)
 * before uploading, keeping registration forms fast on slow mobile networks.
 * Non-browser formats (e.g. raw HEIC on Chrome) pass through unchanged for server sharp conversion.
 */
export async function compressImageForUpload(file, { maxSide = 1600, quality = 0.82 } = {}) {
  if (!file || !(file instanceof File)) return file;
  // Skip tiny files (< 350 KB) unless they aren't webp yet and easily convertible
  if (file.size < 350 * 1024 && file.type === 'image/webp') return file;

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          const ratio = Math.min(maxSide / w, maxSide / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob) {
              resolve(file);
              return;
            }
            const base = (file.name || 'upload').replace(/\.[^.]+$/, '');
            const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
            resolve(new File([blob], `${base}.${ext}`, { type: blob.type }));
          },
          'image/webp',
          quality
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}
