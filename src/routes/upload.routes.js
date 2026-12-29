const express = require('express');
const crypto = require('crypto');
const { verifyJWT } = require('../middleware/auth');

const router = express.Router();

const ALLOWED_DATA_PREFIXES = [
  'data:image/jpeg;base64,',
  'data:image/jpg;base64,',
  'data:image/png;base64,',
  'data:image/webp;base64,',
  'data:image/gif;base64,',
];

/**
 * Signed Cloudinary image upload proxy (keeps CLOUDINARY_API_SECRET server-side).
 * Falls back to ImgBB only if Cloudinary is not configured and IMGBB_API_KEY is present.
 */
router.post('/upload', verifyJWT, async (req, res, next) => {
  try {
    const rawImage = req.body?.image;
    const folder = String(req.body?.folder || 'ecosort').replace(/[^a-z0-9/_-]/gi, '');

    if (!rawImage || typeof rawImage !== 'string') {
      return res.status(400).json({ message: 'Image data is required.' });
    }

    if (rawImage.startsWith('data:')) {
      const lower = rawImage.slice(0, 40).toLowerCase();
      if (!ALLOWED_DATA_PREFIXES.some((p) => lower.startsWith(p))) {
        return res.status(400).json({
          message: 'Unsupported image format. Please upload JPG, PNG, WebP, or GIF.',
        });
      }
    }

    const base64Body = rawImage.includes('base64,') ? rawImage.split('base64,')[1] : rawImage;
    if (base64Body.length > 7_500_000) {
      return res.status(400).json({ message: 'Image file must be under 5 MB.' });
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    const cloudinaryConfigured =
      cloudName &&
      apiKey &&
      apiSecret &&
      !cloudName.includes('your_cloudinary') &&
      !cloudName.includes('replace_with');

    if (cloudinaryConfigured) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signatureBase = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
      const signature = crypto.createHash('sha1').update(signatureBase).digest('hex');

      const form = new FormData();
      form.append('file', rawImage.startsWith('data:') ? rawImage : `data:image/png;base64,${rawImage}`);
      form.append('api_key', apiKey);
      form.append('timestamp', String(timestamp));
      form.append('folder', folder);
      form.append('signature', signature);

      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
        { method: 'POST', body: form }
      );
      const result = await response.json();

      if (!response.ok || !result?.secure_url) {
        return res.status(502).json({
          message: result?.error?.message || 'Cloudinary upload failed.',
          code: 'UPLOAD_FAILED',
        });
      }

      return res.status(201).json({
        url: result.secure_url,
        publicId: result.public_id,
        provider: 'cloudinary',
      });
    }

    // Optional fallback to ImgBB if configured
    const imgbbKey = process.env.IMGBB_API_KEY;
    if (imgbbKey && !imgbbKey.includes('your_imgbb') && !imgbbKey.includes('replace_with')) {
      const body = new URLSearchParams();
      body.append('image', base64Body);
      const r = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(imgbbKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json = await r.json();
      if (r.ok && json?.success && json?.data?.url) {
        return res.status(201).json({
          url: json.data.display_url || json.data.url,
          provider: 'imgbb',
        });
      }
      return res.status(502).json({
        message: json?.error?.message || 'Image hosting upload failed.',
        code: 'UPLOAD_FAILED',
      });
    }

    return res.status(503).json({
      message: 'Cloudinary is not configured on the server. Add CLOUDINARY_* keys to .env.',
      code: 'IMAGE_HOST_NOT_CONFIGURED',
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
