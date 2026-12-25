// Ленивый JS-fallback для распознавания QR (когда нет BarcodeDetector).
// Собирается отдельным ассетом webapp/qr-decoder.js и грузится только при сканировании.
import jsQR from 'jsqr';

function decodeQrImageData(imageData) {
  try {
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return '';
    const code = jsQR(imageData.data, imageData.width, imageData.height);
    return code && code.data ? String(code.data) : '';
  } catch (err) {
    return '';
  }
}

if (typeof window !== 'undefined') {
  window.CardMinderDecodeQr = decodeQrImageData;
}
