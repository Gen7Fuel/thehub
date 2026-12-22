const { BlobServiceClient } = require('@azure/storage-blob');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { IMAGE_ID } = require('../models/documentation/schemaFields');

const IMAGE_LIMIT = 20 * 1024 * 1024;
const CONTENT_TYPE = 'image/webp';
const allowedFormats = new Set(['png', 'jpeg', 'webp']);
let container;

function imageContainer() {
  if (!container) {
    const connection = process.env.AZURE_STORAGE_CONNECTION_STRING;
    if (!connection) throw Object.assign(new Error('Documentation image storage is unavailable.'), { status: 503 });
    container = BlobServiceClient.fromConnectionString(connection)
      .getContainerClient(process.env.HUB_DOC_IMAGES_CONTAINER || 'hub-doc-images');
  }
  return container;
}

function imageBlob(imageId) {
  const prefix = process.env.HOST === 'VPS' ? 'hub-doc-images' : 'hub-doc-images-dev';
  return imageContainer().getBlockBlobClient(`${prefix}/${imageId}.webp`);
}

async function uploadDocumentationImage(buffer, sectionId, uploaderId) {
  let data;
  try {
    const image = sharp(buffer, { limitInputPixels: 24_000_000 });
    const metadata = await image.metadata();
    if (!allowedFormats.has(metadata.format)) throw new Error('Unsupported image');
    data = await image.rotate().webp({ quality: 90 }).toBuffer();
  } catch {
    throw Object.assign(new Error('Select a valid PNG, JPEG, or WebP image up to 24 megapixels.'), { status: 400 });
  }

  const target = imageContainer();
  await target.createIfNotExists();
  const { blobPublicAccess } = await target.getProperties();
  if (blobPublicAccess) {
    throw Object.assign(new Error('Documentation image storage must be private.'), { status: 503 });
  }

  const imageId = randomUUID();
  await imageBlob(imageId).uploadData(data, {
    blobHTTPHeaders: { blobContentType: CONTENT_TYPE },
    metadata: { sectionid: String(sectionId), uploaderid: String(uploaderId) },
  });
  return imageId;
}

async function downloadDocumentationImage(imageId) {
  if (!IMAGE_ID.test(imageId)) return null;
  try {
    return await imageBlob(imageId).download();
  } catch (error) {
    if (error.statusCode === 404) return null;
    throw error;
  }
}

async function deleteDocumentationImage(imageId) {
  if (IMAGE_ID.test(imageId)) await imageBlob(imageId).deleteIfExists();
}

async function isPendingImageFor(imageId, sectionId, userId) {
  if (!IMAGE_ID.test(imageId)) return false;
  try {
    const { metadata } = await imageBlob(imageId).getProperties();
    return metadata?.sectionid === String(sectionId) && metadata.uploaderid === String(userId);
  } catch (error) {
    if (error.statusCode === 404) return false;
    throw error;
  }
}

module.exports = { IMAGE_LIMIT, CONTENT_TYPE, uploadDocumentationImage, downloadDocumentationImage, deleteDocumentationImage, isPendingImageFor };
