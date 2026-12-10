const { createHash, createHmac, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { enqueueFileUpload, getFileUpload } = require("../queues/cdnUploadQueue");
const { BLUR_THRESHOLD, calculateLaplacianVariance } = require("../utils/blurDetector");

const MIN_SCORE = 600;
const WARNING_SCORE = 2000;
const MAX_PHOTO_BYTES = 50 * 1024 * 1024;
const PHOTO_CHECK_AUDIENCE = "hub:invoice-photo-check";
const PHOTO_CHECK_TTL = "30m";
const photoDigest = (buffer) => createHash("sha256").update(buffer).digest("hex");
// Keep photo receipts separate from tokens used for authentication.
const receiptKey = () => createHmac("sha256", process.env.JWT_SECRET)
  .update(PHOTO_CHECK_AUDIENCE)
  .digest();

async function checkInvoicePhoto(buffer) {
  const { score } = await calculateLaplacianVariance(buffer);
  if (!Number.isFinite(score)) {
    throw Object.assign(new Error("This image could not be checked. Choose another photo."), { status: 422 });
  }
  const quality = score < MIN_SCORE ? "retake" : score < WARNING_SCORE ? "warning" : "clear";
  return { score, quality };
}

async function reviewInvoicePhoto(file, userId) {
  const result = await checkInvoicePhoto(file.buffer);
  if (result.quality === "retake") return result;
  const checkToken = jwt.sign(
    { digest: photoDigest(file.buffer), score: result.score },
    receiptKey(),
    {
      algorithm: "HS256",
      audience: PHOTO_CHECK_AUDIENCE,
      subject: String(userId),
      jwtid: randomUUID(),
      expiresIn: PHOTO_CHECK_TTL,
    },
  );
  return { ...result, checkToken };
}

async function queueInvoicePhoto(file, checkToken, userId) {
  const key = receiptKey();
  let check;
  try {
    check = jwt.verify(checkToken, key, {
      algorithms: ["HS256"],
      audience: PHOTO_CHECK_AUDIENCE,
      subject: String(userId),
    });
    if (!check.jti || !Number.isFinite(check.score) || check.score < MIN_SCORE ||
        check.digest !== photoDigest(file.buffer)) throw new Error();
  } catch {
    throw Object.assign(new Error("This photo check is missing, expired, or does not match the file. Select the photo again."), { status: 422 });
  }

  const uploadId = `invoice-photo-${check.jti}`;
  const priorUpload = await getFileUpload(uploadId);
  if (priorUpload?.status === "failed") {
    throw Object.assign(new Error("This photo failed to upload. Select it again to retry."), { status: 422 });
  }
  if (priorUpload) return { uploadId };

  await enqueueFileUpload(file.buffer, {
    purpose: "invoice-photo",
    ownerId: String(userId),
    score: check.score,
    originalName: "invoice-photo",
    mimeType: file.mimetype,
    convertToPng: true,
  }, { jobId: uploadId });
  return { uploadId };
}

async function getInvoicePhoto(uploadId, userId) {
  const upload = await getFileUpload(uploadId);
  if (upload?.metadata?.purpose !== "invoice-photo" ||
      upload.metadata.ownerId !== String(userId)) return null;

  if (upload.status === "ready") {
    return { status: "ready", name: upload.filename, score: upload.metadata.score };
  }
  return { status: upload.status };
}

async function prepareInvoiceImages(images, userId, existingImages = []) {
  const filenames = [];
  const knownImages = [...existingImages];
  for (const [index, image] of images.entries()) {
    if (typeof image === "string" && image.startsWith("data:")) {
      const match = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(image);
      if (!match || match[1].length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4) {
        throw Object.assign(new Error(`Page ${index + 1} is not a supported image.`), { status: 422 });
      }
      const { quality } = await checkInvoicePhoto(Buffer.from(match[1], "base64"));
      if (quality === "retake") {
        throw Object.assign(new Error(`Page ${index + 1} looks too blurry. Retake it before submitting.`), { status: 422 });
      }
      filenames.push(image);
      continue;
    }

    if (image?.uploadId) {
      const photo = await getInvoicePhoto(image.uploadId, userId);
      if (photo?.status !== "ready" || photo.name !== image.name) {
        throw Object.assign(new Error(`Page ${index + 1} is unavailable or still uploading. Check the photo and try again.`), { status: 409 });
      }
      knownImages.push({ name: photo.name, laplacianScore: photo.score, isFlaggedBlur: photo.score < BLUR_THRESHOLD });
      filenames.push(photo.name);
      continue;
    }

    const name = typeof image === "string" ? image : image?.name;
    if (!name || !existingImages.some((stored) => (typeof stored === "string" ? stored : stored.name) === name)) {
      throw Object.assign(new Error(`Page ${index + 1} is not an uploaded invoice image.`), { status: 422 });
    }
    filenames.push(name);
  }
  return { invoiceImages: filenames, existingImages: knownImages };
}

module.exports = { MAX_PHOTO_BYTES, reviewInvoicePhoto, queueInvoicePhoto, getInvoicePhoto, prepareInvoiceImages };
