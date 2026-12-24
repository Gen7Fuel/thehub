const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const { listShiftFiles, readShiftFile, checkShiftFile } = require('../services/shiftSftp');

async function main() {
  const [site, shift, ...rest] = process.argv.slice(2);
  if (!site?.trim() || !/^\d+$/.test(shift || '') || rest.length) {
    console.error('Usage: node manual/checkShiftSftp.js "<site>" "<shift number>"');
    process.exitCode = 1;
    return;
  }

  await mongoose.connect(process.env.MONGO_URI, {
    autoCreate: false,
    autoIndex: false,
    serverSelectionTimeoutMS: 10000,
  });
  try {
    const { files } = await listShiftFiles(site);
    const { valid } = await checkShiftFile(site, shift);
    const { name, content } = await readShiftFile(site, shift);
    if (!valid || typeof content !== 'string' || !content.length ||
        !files.some((file) => file.name === name)) {
      throw new Error('Shift report did not pass verification');
    }
    console.log(JSON.stringify({
      mode: process.env.SHIFT_SFTP_MODE || 'bridge',
      bytes: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
    }));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error('SFT verification failed', { status: error.status || 'unknown' });
  process.exitCode = 1;
});
