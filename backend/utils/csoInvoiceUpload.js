const { cdnServiceUrl } = require('./cdnService');
// const fs = require("fs");
// const path = require("path");
// const axios = require("axios");
// const { chromium } = require("playwright-extra");
// const stealth = require("puppeteer-extra-plugin-stealth")();
// const { emailQueue } = require("../queues/emailQueue");
// const CsoInvoice = require("../models/CsoInvoice");

// // Inject stealth plugin layers into the chromium driver bundle
// chromium.use(stealth);

// /**
//  * Executes Phase 1 & Phase 2 Invoice Data entry automation inside Docflow Scanner.
//  * Pulls variables entirely from MongoDB collections by matching object records.
//  * * @param {object} params - Explicit tracking identification payload wrapper
//  * @param {string} params.invoiceId - The MongoDB ObjectId instance of the CsoInvoice
//  */
// async function processInvoiceAutomation({ invoiceId }) {
//   console.log(
//     `🤖 Initializing Merged Docflow Processing Pipeline for Invoice ID: ${invoiceId}...`,
//   );

//   // 1. Resolve Document Context from MongoDB Collections
//   const invoice = await CsoInvoice.findById(invoiceId);
//   if (!invoice) {
//     throw new Error(
//       `Invoice with DB Ref ID ${invoiceId} does not exist inside historical tracking storage.`,
//     );
//   }

//   const {
//     siteCsoCode, // Target Petrosoft station code (e.g., '78207')
//     invoiceDate, // Stored Date format: 'YYYY-MM-DD'
//     vendorCode,
//     docNumber,
//     methodOfPayment, // 'check', 'cash', 'credit', etc.
//     checkNumber,
//     totalCost,
//     images, // Array of image file paths/filenames on CDN
//   } = invoice;

//   // Format tracking date variables for verification checks on right-hand form
//   const [year, monthStr, dayStr] = invoiceDate.split("-");
//   const cleanDay = parseInt(dayStr, 10).toString();
//   const formattedUIDate = `${monthStr}/${dayStr}/${year}`; // Formats to MM/DD/YYYY to match ExtJS displayfield text string

//   // Setup services folder paths locally for temporary verification storage snapshots
//   const outputDir = path.join(__dirname, "services");
//   if (!fs.existsSync(outputDir)) {
//     fs.mkdirSync(outputDir, { recursive: true });
//   }

//   const systemChromiumPath =
//     process.env.CHROMIUM_PATH ||
//     (fs.existsSync("/usr/bin/chromium-browser")
//       ? "/usr/bin/chromium-browser"
//       : fs.existsSync("/usr/bin/chromium")
//         ? "/usr/bin/chromium"
//         : undefined);

//   const browser = await chromium.launch({
//     headless: true,
//     executablePath: systemChromiumPath,
//     args: [
//       "--no-sandbox",
//       "--disable-setuid-sandbox",
//       "--disable-dev-shm-usage",
//     ],
//   });

//   const context = await browser.newContext({
//     viewport: { width: 1400, height: 1000 },
//     userAgent:
//       "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
//   });

//   const page = await context.newPage();

//   try {
//     // =========================================================================
//     // PHASE 1: NAVIGATE TO DOCFLOW & TRACK TARGETING DATE
//     // =========================================================================

//     console.log("🔑 Authenticating with CStoreOffice Portal...");
//     await page.goto("https://03.cstoreoffice.com", {
//       waitUntil: "networkidle",
//       timeout: 60000,
//     });
//     await page.waitForSelector("#username", {
//       state: "visible",
//       timeout: 15000,
//     });
//     await page.fill("#username", process.env.PETROSOFT_USERNAME);
//     await page.fill("#password", process.env.PETROSOFT_PASSWORD);
//     await page.click("#kc-login");
//     await page.waitForLoadState("networkidle");

//     console.log("📂 Routing straight into Docflow Scanner matrix...");
//     const docflowUrl =
//       "https://docflow.cstoreoffice.com/app.php/docflow/scanner";
//     await page.goto(docflowUrl, { waitUntil: "load", timeout: 60000 });

//     // Wait for ExtJS container sidebar elements to load safely
//     await page.waitForSelector(`[id="station${siteCsoCode}"]`, {
//       state: "visible",
//       timeout: 30000,
//     });

//     console.log(
//       `🎯 Targeting station button selector: #station${siteCsoCode}-btnEl`,
//     );
//     const stationButton = page.locator(`#station${siteCsoCode}-btnEl`);
//     await stationButton.click();
//     await page.waitForTimeout(2000);

//     const targetDateId = `app-calendar-month-day-${year}${monthStr}${dayStr}`;
//     const monthsArray = [
//       "January",
//       "February",
//       "March",
//       "April",
//       "May",
//       "June",
//       "July",
//       "August",
//       "September",
//       "October",
//       "November",
//       "December",
//     ];
//     const targetMonthLabel = `${monthsArray[parseInt(monthStr, 10) - 1]}, ${year}`;

//     console.log(
//       `📆 Navigating calendar grid wrapper to find: ${targetMonthLabel}`,
//     );

//     let currentMonthLabelText = await page
//       .locator("#app-calendar-tb-month")
//       .innerText();
//     let escapeAttempts = 0;

//     while (
//       currentMonthLabelText.trim() !== targetMonthLabel &&
//       escapeAttempts < 24
//     ) {
//       escapeAttempts++;
//       const currentLabelParts = currentMonthLabelText.split(",");
//       const currentYear = parseInt(currentLabelParts[1].trim(), 10);
//       const currentMonthIndex = monthsArray.indexOf(
//         currentLabelParts[0].trim(),
//       );
//       const targetMonthIndex = parseInt(monthStr, 10) - 1;
//       const targetYearInt = parseInt(year, 10);

//       if (
//         targetYearInt < currentYear ||
//         (targetYearInt === currentYear && targetMonthIndex < currentMonthIndex)
//       ) {
//         console.log("⏮️ Clicking back a month...");
//         await page.click("#app-calendar-tb-prev-btnEl");
//       } else {
//         console.log("⏭️ Clicking forward a month...");
//         await page.click("#app-calendar-tb-next-btnEl");
//       }

//       await page.waitForTimeout(1000);
//       currentMonthLabelText = await page
//         .locator("#app-calendar-tb-month")
//         .innerText();
//     }

//     console.log(
//       `📌 Attempting interaction on cell element mapping to ID: ${targetDateId}`,
//     );
//     const targetEventDayId = targetDateId.replace("-day-", "-ev-day-");
//     const foregroundCell = page.locator(`td[id="${targetEventDayId}"] div`);
//     const backgroundCell = page.locator(`td[id="${targetDateId}"]`);

//     if ((await foregroundCell.count()) > 0) {
//       console.log(
//         `✨ Foreground intercepting visual title element resolved (#${targetEventDayId}). Clicking it directly...`,
//       );
//       await foregroundCell.first().click();
//     } else {
//       console.log(
//         `⚡ Foreground element missing. Forcing click handshake execution matrix directly on background cell...`,
//       );
//       await backgroundCell.first().click({ force: true });
//     }

//     await page.waitForTimeout(3000);

//     // =========================================================================
//     // PHASE 2: NEW DOCUMENT DIALOG TRIGGER & CDN IMAGE DOWNLOAD
//     // =========================================================================

//     console.log(
//       "➕ Clicking '+ New Document' operation element to construct modal trigger context...",
//     );
//     // Using a class + button text combination selector instead of dynamic #button-1023
//     const newDocButton = page.locator(
//       '.doc-scan-btn button:has-text("New Document")',
//     );
//     await newDocButton.waitFor({ state: "visible" });
//     await newDocButton.click();

//     // FIXED: Instead of the dynamic `#document-1111`, target the constant class selector `.documentWindow`
//     const modalWindow = page.locator(".x-window.documentWindow");
//     await modalWindow.waitFor({ state: "visible", timeout: 15000 });

//     const localFilePaths = [];
//     const tempDir = path.join(__dirname, "temp_downloads");
//     if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

//     console.log(
//       `📥 Querying asset payloads. Syncing ${images.length} images from CDN environment...`,
//     );
//     for (const filename of images) {
//       const cdnUrl = `http://cdn:5001/cdn/download/${filename}`;
//       const localPath = path.join(tempDir, filename);

//       const response = await axios({
//         method: "GET",
//         url: cdnUrl,
//         responseType: "stream",
//       });

//       const writer = fs.createWriteStream(localPath);
//       response.data.pipe(writer);

//       await new Promise((resolve, reject) => {
//         writer.on("finish", resolve);
//         writer.on("error", reject);
//       });
//       localFilePaths.push(localPath);
//     }

//     // FIXED: Target the upload button scope via class name inside the active document window context
//     console.log(
//       "💾 Uploading file structures into active container memory stream...",
//     );
//     await modalWindow.locator(".imgButtonUpload button").click();

//     // FIXED: Target the dynamic hidden file input element cleanly using its standard functional CSS class
//     const fileInputHandle = modalWindow.locator("input.x-form-file-input");
//     await fileInputHandle.setInputFiles(localFilePaths);
//     await page.waitForTimeout(3000); // Give ExtJS ample time to process thumbnail view buffers

//     // =========================================================================
//     // PHASE 2: DATA TRANSFORMATION, MOP EVALUATION, & VERIFICATION
//     // =========================================================================

//     console.log("📝 Commencing Form field alignment mapping values...");

//     // 1. Date Validation Handshake Rules via display field lookups inside the form container
//     const uiDateText = await modalWindow
//       .locator(".documentForm .x-form-display-field")
//       .first()
//       .innerText();
//     if (uiDateText.trim() !== formattedUIDate) {
//       throw new Error(
//         `Critical Date Contradiction: Form displays ${uiDateText.trim()} but database demands validation matching ${formattedUIDate}. Executing script cancellation.`,
//       );
//     }
//     console.log("✅ Target UI Calendar Date matches loaded DB parameters.");

//     // FIXED: Targets inputs securely across rendering sessions using unique "name" attributes
//     // 2. Map Vendor Identifier
//     const vendorInput = modalWindow.locator('input[name="vendor_id"]');
//     await vendorInput.fill(vendorCode);
//     await page.keyboard.press("Enter");

//     // 3. Document ID Value Mapping
//     await modalWindow.locator('input[name="document_id"]').fill(docNumber);

//     // 4. Mode of Payment Selection Layer
//     const mopInput = modalWindow.locator('input[name="payment_type"]');
//     await mopInput.fill(methodOfPayment);
//     await page.keyboard.press("Enter");
//     await page.waitForTimeout(1000); // Wait for the structural layout adjustment animation to drop

//     // Conditional Mapping Step: If selection evaluation resolves as 'check', handle visible text box element safely
//     if (methodOfPayment.toLowerCase() === "check") {
//       console.log(
//         `🔍 MOP evaluated as 'check'. Intercepting visible tracking field layer for value: ${checkNumber}`,
//       );
//       const checkField = modalWindow.locator('input[name="check_number"]');
//       await checkField.waitFor({ state: "visible", timeout: 5000 });
//       await checkField.fill(String(checkNumber));
//     }

//     // 5. Populate Accounting Balance total cost values
//     await modalWindow
//       .locator('input[name="total_cost"]')
//       .fill(String(totalCost));
//     await page.waitForTimeout(2000); // Wait for input focus changes to resolve layout processing styles

//     // =========================================================================
//     // SCREENSHOT EVIDENCE PROOFS & CLEAN UP WORKSPACE
//     // =========================================================================

//     const screenshotPath = path.join(
//       outputDir,
//       `phase2_success_${siteCsoCode}_${invoiceId}.png`,
//     );
//     await page.screenshot({ path: screenshotPath, fullPage: true });
//     console.log(
//       `📸 Process completion snapshot recorded under services directory: ${screenshotPath}`,
//     );

//     // Flush temporary local down-streams safely away
//     localFilePaths.forEach((filePath) => {
//       if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
//     });

//     // Close runtime browser layer execution models
//     await browser.close();
//     return { success: true };
//   } catch (error) {
//     console.error("❌ AUTOMATION EXECUTION FAULT AT RUNTIME:", error);

//     try {
//       const errScreenshotPath = path.join(
//         outputDir,
//         `automation_error_${siteCsoCode}_${invoiceId}.png`,
//       );
//       await page.screenshot({ path: errScreenshotPath, fullPage: true });
//       console.log(
//         `📸 Technical exception proof written to: ${errScreenshotPath}`,
//       );
//     } catch (ssErr) {
//       console.error("Failed writing fallback diagnostic screenshots:", ssErr);
//     }

//     // Fallback Alert Email Formatting Layer
//     const systemAlertHtml = `
//       <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #f87171; border-radius: 16px; background-color: #ffffff;">
//         <div style="background-color: #fef2f2; border-left: 4px solid #dc2626; padding: 16px; border-radius: 8px; margin-bottom: 20px;">
//           <h2 style="color: #991b1b; margin: 0 0 8px 0; font-size: 16px; font-weight: 800; text-transform: uppercase;">
//             ⚠️ Critical Failure: Invoice Input Engine Exception
//           </h2>
//           <p style="color: #b91c1c; margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5;">
//             An automation fault suspended script operations processing invoice updates for Station CSO Code: <strong>${siteCsoCode}</strong>.
//           </p>
//         </div>
//         <div style="margin-bottom: 24px; background-color: #f8fafc; border: 1px solid #e2e8f0; padding: 14px; border-radius: 8px;">
//           <strong style="color: #0f172a; font-size: 13px; text-transform: uppercase;">Error Blueprint Context:</strong>
//           <p style="font-family: monospace; font-size: 13px; color: #ef4444; margin: 8px 0 0 0; white-space: pre-wrap;">${error.message}</p>
//         </div>
//       </div>
//     `;

//     await emailQueue.add(`docflow-error-${Date.now()}`, {
//       to: "daksh@gen7fuel.com",
//       subject: `🚨 Hub Automation Pipeline Breakpoint (Station: ${siteCsoCode})`,
//       html: systemAlertHtml,
//     });

//     await browser.close();
//     throw error;
//   }
// }

// module.exports = { processInvoiceAutomation };

const axios = require("axios");
const FormData = require("form-data");
const { chromium } = require("playwright-extra");
const stealth = require("puppeteer-extra-plugin-stealth")();
const { emailQueue } = require("../queues/emailQueue");
const CsoInvoice = require("../models/CsoInvoice");
const User = require("../models/User");
const Location = require("../models/Location"); // Make sure to import your Location model
const { pushNotification } = require("../services/notificationService");
const fs = require("fs");
const path = require("path");
const os = require("os");

// Inject stealth plugin layers into the chromium driver bundle
chromium.use(stealth);

/**
 * Uploads an in-memory buffer directly to the CDN server.
 * @param {Buffer} buffer - File buffer
 * @param {string} filename - Target original name
 * @returns {Promise<string>} The uploaded CDN filename
 */
async function uploadBufferToCDN(buffer, filename) {
  const formData = new FormData();
  formData.append("file", buffer, { filename });

  const response = await axios.post(cdnServiceUrl('upload'), formData, {
    headers: formData.getHeaders(),
  });

  if (response.data && response.data.filename) {
    return response.data.filename;
  }
  throw new Error("CDN server response missing filename property.");
}

/**
 * Executes Phase 1 & Phase 2 Invoice Data entry automation inside Docflow Scanner.
 * @param {object} params
 * @param {string} params.invoiceId - The MongoDB ObjectId instance of the CsoInvoice
 */
async function processInvoiceAutomation({ invoiceId, io }) {
  console.log(
    `🤖 Initializing Docflow Processing Pipeline for Invoice ID: ${invoiceId}...`,
  );

  // 1. Resolve Document Context from MongoDB
  const invoice = await CsoInvoice.findById(invoiceId);
  if (!invoice) {
    throw new Error(
      `Invoice with DB Ref ID ${invoiceId} does not exist inside historical tracking storage.`,
    );
  }

  const currentAttempt = (invoice.logs ? invoice.logs.length : 0) + 1;

  // =========================================================================
  // MAX ATTEMPTS GUARD: STOP EXECUTION IF CURRENT ATTEMPT REACHES 4
  // =========================================================================
  if (currentAttempt >= 4) {
    const maxAttemptErrorMsg = `Maximum retry attempts reached (${currentAttempt - 1}/3). Automation halted for this invoice. Kindly contact admin for more information`;
    console.warn(`🛑 ${maxAttemptErrorMsg} [Invoice ID: ${invoiceId}]`);

    const maxAttemptLogEntry = {
      attemptNumber: currentAttempt,
      timestamp: new Date(),
      status: "failed_cso_upload",
      errorCategory: "MAX_ATTEMPTS_EXCEEDED",
      message: maxAttemptErrorMsg,
      rawError: maxAttemptErrorMsg,
      errorScreenshotFilename: null,
      executionStep: "ATTEMPT_LIMIT_GUARD",
    };

    await CsoInvoice.findByIdAndUpdate(invoiceId, {
      status: "failed_cso_upload",
      csoUploadError: maxAttemptErrorMsg,
      $push: { logs: maxAttemptLogEntry },
    });

    const maxAttemptAlertHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #f87171; border-radius: 16px; background-color: #ffffff;">
        <div style="background-color: #fef2f2; border-left: 4px solid #dc2626; padding: 16px; border-radius: 8px; margin-bottom: 20px;">
          <h2 style="color: #991b1b; margin: 0 0 8px 0; font-size: 16px; font-weight: 800; text-transform: uppercase;">
            🛑 Max Retries Exceeded: Invoice Input Halted
          </h2>
          <p style="color: #b91c1c; margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5;">
            Automation halted after reaching 3 failed attempts for Station CSO Code: <strong>${invoice.siteCsoCode}</strong>.
          </p>
        </div>
        <div style="margin-bottom: 24px; background-color: #f8fafc; border: 1px solid #e2e8f0; padding: 14px; border-radius: 8px;">
          <strong style="color: #0f172a; font-size: 13px; text-transform: uppercase;">Invoice Doc #:</strong>
          <p style="font-family: monospace; font-size: 13px; color: #0284c7; margin: 4px 0 12px 0;">${invoice.docNumber}</p>
          <strong style="color: #0f172a; font-size: 13px; text-transform: uppercase;">Reason:</strong>
          <p style="font-family: monospace; font-size: 13px; color: #dc2626; margin: 8px 0 0 0;">${maxAttemptErrorMsg}</p>
        </div>
      </div>
    `;

    await emailQueue.add(`docflow-max-attempts-${Date.now()}`, {
      to: "daksh@gen7fuel.com",
      subject: `🛑 Max Retries Reached (Station: ${invoice.siteCsoCode}, Doc: ${invoice.docNumber})`,
      html: maxAttemptAlertHtml,
    });

    return { success: false, reason: "MAX_ATTEMPTS_EXCEEDED" };
  }

  let currentExecutionStep = "INITIALIZATION";

  const {
    siteCsoCode,
    invoiceDate, // Stored Date format: 'YYYY-MM-DD'
    vendorCode,
    vendorName,
    docNumber,
    methodOfPayment,
    checkNumber,
    totalCost,
    images, // Array of filenames on CDN
  } = invoice;

  // Format date for the Docflow dialog (MM/DD/YYYY)
  const [year, monthStr, dayStr] = invoiceDate.split("-");
  const formattedUIDate = `${monthStr}/${dayStr}/${year}`;

  const systemChromiumPath =
    process.env.CHROMIUM_PATH ||
    (require("fs").existsSync("/usr/bin/chromium-browser")
      ? "/usr/bin/chromium-browser"
      : require("fs").existsSync("/usr/bin/chromium")
        ? "/usr/bin/chromium"
        : undefined);

  const browser = await chromium.launch({
    headless: true,
    executablePath: systemChromiumPath,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  const context = await browser.newContext({
    viewport: { width: 1400, height: 1000 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  });

  const page = await context.newPage();

  try {
    // =========================================================================
    // PHASE 1: NAVIGATE TO DOCFLOW & TRACK TARGETING DATE
    // =========================================================================
    currentExecutionStep = "PORTAL_AUTHENTICATION";
    console.log("🔑 Authenticating with CStoreOffice Portal...");
    await page.goto("https://03.cstoreoffice.com", {
      waitUntil: "networkidle",
      timeout: 60000,
    });
    await page.waitForSelector("#username", {
      state: "visible",
      timeout: 15000,
    });
    await page.fill("#username", process.env.PETROSOFT_USERNAME);
    await page.fill("#password", process.env.PETROSOFT_PASSWORD);
    await page.click("#kc-login");
    await page.waitForLoadState("networkidle");

    currentExecutionStep = "NAVIGATE_DOCFLOW";
    console.log("📂 Routing straight into Docflow Scanner matrix...");
    const docflowUrl =
      "https://docflow.cstoreoffice.com/app.php/docflow/scanner";
    await page.goto(docflowUrl, { waitUntil: "load", timeout: 60000 });

    await page.waitForSelector(`[id="station${siteCsoCode}"]`, {
      state: "visible",
      timeout: 30000,
    });

    console.log(
      `🎯 Targeting station button selector: #station${siteCsoCode}-btnEl`,
    );
    const stationButton = page.locator(`#station${siteCsoCode}-btnEl`);
    await stationButton.click();
    await page.waitForTimeout(2000);

    currentExecutionStep = "CALENDAR_SELECTION";
    const targetDateId = `app-calendar-month-day-${year}${monthStr}${dayStr}`;
    const monthsArray = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];
    const targetMonthLabel = `${monthsArray[parseInt(monthStr, 10) - 1]}, ${year}`;

    console.log(
      `📆 Navigating calendar grid wrapper to find: ${targetMonthLabel}`,
    );

    let currentMonthLabelText = await page
      .locator("#app-calendar-tb-month")
      .innerText();
    let escapeAttempts = 0;

    while (
      currentMonthLabelText.trim() !== targetMonthLabel &&
      escapeAttempts < 24
    ) {
      escapeAttempts++;
      const currentLabelParts = currentMonthLabelText.split(",");
      const currentYear = parseInt(currentLabelParts[1].trim(), 10);
      const currentMonthIndex = monthsArray.indexOf(
        currentLabelParts[0].trim(),
      );
      const targetMonthIndex = parseInt(monthStr, 10) - 1;
      const targetYearInt = parseInt(year, 10);

      if (
        targetYearInt < currentYear ||
        (targetYearInt === currentYear && targetMonthIndex < currentMonthIndex)
      ) {
        await page.click("#app-calendar-tb-prev-btnEl");
      } else {
        await page.click("#app-calendar-tb-next-btnEl");
      }

      await page.waitForTimeout(1000);
      currentMonthLabelText = await page
        .locator("#app-calendar-tb-month")
        .innerText();
    }

    const targetEventDayId = targetDateId.replace("-day-", "-ev-day-");
    const foregroundCell = page.locator(`td[id="${targetEventDayId}"] div`);
    const backgroundCell = page.locator(`td[id="${targetDateId}"]`);

    if ((await foregroundCell.count()) > 0) {
      await foregroundCell.first().click();
    } else {
      await backgroundCell.first().click({ force: true });
    }

    await page.waitForTimeout(3000);

    // // =========================================================================
    // // PHASE 2: NEW DOCUMENT DIALOG & IN-MEMORY FILE UPLOAD
    // // =========================================================================
    // currentExecutionStep = "OPEN_NEW_DOC_DIALOG";
    // console.log("➕ Triggering '+ New Document' modal...");
    // const newDocButton = page.locator('.doc-scan-btn button:has-text("New Document")');
    // await newDocButton.waitFor({ state: "visible" });
    // await newDocButton.click();

    // const modalWindow = page.locator(".x-window.documentWindow");
    // await modalWindow.waitFor({ state: "visible", timeout: 15000 });

    // currentExecutionStep = "CDN_IMAGE_STREAMING";
    // console.log(`📥 Downloading ${images.length} image payloads directly into RAM...`);

    // const inMemoryFiles = [];
    // for (let i = 0; i < images.length; i++) {
    //   const filename = images[i];
    //   const cdnUrl = `http://cdn:5001/cdn/download/${filename}`;

    //   const response = await axios.get(cdnUrl, { responseType: "arraybuffer" });
    //   inMemoryFiles.push({
    //     name: filename,
    //     mimeType: response.headers["content-type"] || "image/png",
    //     buffer: Buffer.from(response.data),
    //   });
    // }

    // await modalWindow.locator(".imgButtonUpload button").click();
    // const fileInputHandle = modalWindow.locator("input.x-form-file-input");
    // await fileInputHandle.setInputFiles(inMemoryFiles);
    // await page.waitForTimeout(3000);
    // =========================================================================
    // PHASE 2: NEW DOCUMENT DIALOG & FILE UPLOAD
    // =========================================================================
    currentExecutionStep = "OPEN_NEW_DOC_DIALOG";
    console.log("➕ Triggering '+ New Document' modal...");
    const newDocButton = page.locator(
      '.doc-scan-btn button:has-text("New Document")',
    );
    await newDocButton.waitFor({ state: "visible" });
    await newDocButton.click();

    const modalWindow = page.locator(".x-window.documentWindow");
    await modalWindow.waitFor({ state: "visible", timeout: 15000 });

    currentExecutionStep = "CDN_IMAGE_STREAMING";
    console.log(
      `📥 Downloading ${images.length} image payloads for file assignment...`,
    );

    // Temporary directory in system memory (/tmp) - safe, ephemeral, independent of repo codebase
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cso-upload-"));
    const localFilePaths = [];

    try {
      if (images.length === 0) {
        throw new Error("Invoice has no images to upload to CStoreOffice.");
      }

      for (let i = 0; i < images.length; i++) {
        const imgItem = images[i];

        // Safely extract string filename whether item is object or string
        const filename = typeof imgItem === "string" ? imgItem : imgItem?.name;

        if (!filename) {
          throw new Error(`Invoice image ${i + 1} has no valid filename.`);
        }

        const cdnUrl = cdnServiceUrl(`download/${encodeURIComponent(filename)}`);

        const response = await axios.get(cdnUrl, {
          responseType: "arraybuffer",
        });
        const tempFilePath = path.join(tempDir, filename);

        fs.writeFileSync(tempFilePath, Buffer.from(response.data));
        localFilePaths.push(tempFilePath);
      }

      currentExecutionStep = "CSO_IMAGE_ATTACHMENT";
      const uploadButton = modalWindow.locator(".imgButtonUpload button");
      const fileInput = modalWindow.locator("input.x-form-file-input");
      const thumbnails = modalWindow.locator(".documentImages .thumb-wrap");
      const uploadError = page
        .locator(".x-window:visible")
        .getByText(/couldn['’]t attach the file|upload failed\. check your connection/i)
        .first();

      for (const [index, localFilePath] of localFilePaths.entries()) {
        const imageNumber = `${index + 1}/${localFilePaths.length}`;
        const nextThumbnail = thumbnails.nth(await thumbnails.count());
        console.log(`📎 Attaching invoice image ${imageNumber} in CStoreOffice...`);
        await uploadButton.click();
        await fileInput.setInputFiles(localFilePath);

        // Wait for CSO to add the new thumbnail and clear any blocking mask.
        const ready = async () => {
          await nextThumbnail.waitFor({ state: "visible", timeout: 90000 });
          await uploadButton.click({ trial: true, timeout: 5000 });
          return !(await uploadError.isVisible());
        };
        const attached = await Promise.race([
          ready(),
          uploadError.waitFor({ state: "visible", timeout: 96000 }).then(() => false),
        ]).catch((error) => {
          throw new Error(
            `CStoreOffice did not finish attaching image ${imageNumber}: ${error.message}`,
            { cause: error },
          );
        });
        if (!attached) {
          throw new Error(
            `CStoreOffice couldn't attach image ${imageNumber}: Upload failed. Check your connection and try again.`,
          );
        }
        console.log(`✅ CStoreOffice displayed the thumbnail for image ${imageNumber}.`);
      }
    } finally {
      // Guaranteed cleanup of system temp files
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
        console.log("🧹 Wiped temporary file buffer.");
      } catch (cleanupErr) {
        console.error("⚠️ Failed to clean up temp files:", cleanupErr.message);
      }
    }

    // =========================================================================
    // PHASE 2: FORM MAPPING & EVALUATION
    // =========================================================================
    currentExecutionStep = "FORM_VALIDATION_DATE";
    // Docflow can show the date as a picker or as a read-only display field.
    const datePicker = modalWindow.locator(
      '.documentForm input[name="date_document"]:visible',
    );
    const legacyDate = modalWindow
      .locator(".documentForm .x-form-display-field:visible")
      .first();
    await datePicker.or(legacyDate).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    const uiDate = (await datePicker.count())
      ? (await datePicker.inputValue()).trim()
      : (await legacyDate.innerText()).trim();

    if (uiDate !== formattedUIDate) {
      console.warn(
        `⚠️ Date Mismatch: UI shows ${uiDate} vs expected ${formattedUIDate}.`,
      );
      await modalWindow.locator(".x-tool img.x-tool-close").click();
      await modalWindow.waitFor({ state: "hidden", timeout: 5000 });

      throw new Error(
        `RETRY_PHASE_1: Invoice date mismatch corrected. Open dialog closed gracefully.`,
      );
    }

    currentExecutionStep = "VENDOR_LOOKUP";
    console.log(`🔍 Mapping Vendor Code: ${vendorCode}`);
    const vendorInput = modalWindow.locator('input[name="vendor_id"]');
    await vendorInput.click();
    await vendorInput.fill("");
    await vendorInput.type(vendorCode, { delay: 100 });
    await page.waitForTimeout(1000);

    // Exact match for (vendorCode) inside ExtJS option text, e.g. "Saputo(10547)"
    const vendorRegExp = new RegExp(`\\(${vendorCode}\\)`);
    const boundListOption = page
      .locator(".x-boundlist-item")
      .filter({ hasText: vendorRegExp });

    try {
      await boundListOption.waitFor({ state: "visible", timeout: 6000 });
      await boundListOption.first().click();
    } catch (dropdownError) {
      // Fallback: If code matching fails, try matching Vendor Name or standard strict string
      const backupVendorOption = page
        .locator(".x-boundlist-item")
        .filter({ hasText: vendorName });

      if ((await backupVendorOption.count()) > 0) {
        await backupVendorOption.first().click();
      } else {
        throw new Error(
          `Vendor Code "${vendorCode}" (${vendorName}) was not found or is not available in CSO.`,
        );
      }
    }

    // Fill Doc Number
    await modalWindow.locator('input[name="document_id"]').fill(docNumber);

    currentExecutionStep = "MOP_SELECTION";

    // 1. Format incoming methodOfPayment (e.g., "money_order" -> "money order")
    const formattedMop = (methodOfPayment || "").replace(/_/g, " ").trim();
    console.log(
      `💳 Selecting Payment Method: ${formattedMop} (Original: ${methodOfPayment})`,
    );

    const mopInput = modalWindow.locator('input[name="payment_type"]');
    const isEft = formattedMop.toLowerCase() === "eft";

    await mopInput.waitFor({ state: "visible", timeout: 5000 });
    if (isEft) {
      // CSO exposes EFT in the full list, but typing it returns no results.
      await modalWindow
        .locator(".x-form-trigger-wrap")
        .filter({ has: page.locator('input[name="payment_type"]') })
        .locator(".x-form-arrow-trigger")
        .click({ timeout: 5000 });
    } else {
      await mopInput.click();
      await mopInput.press("ControlOrMeta+a");
      await mopInput.press("Backspace");
      await mopInput.fill("");
      await mopInput.type(formattedMop, { delay: 100 });
      await page.waitForTimeout(1000);
    }

    // 4. Safely escape regex characters for dynamic matching
    const escapedMop = formattedMop.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mopRegExp = new RegExp(`^${escapedMop}$`, "i");

    const mopOptions = page.locator(".x-boundlist-item:visible");
    const mopBoundListOption = mopOptions.filter({ hasText: mopRegExp });

    try {
      await mopBoundListOption.waitFor({ state: "visible", timeout: 5000 });
      await mopBoundListOption.first().click();
    } catch (mopDropdownError) {
      const backupOption = mopOptions.filter({ hasText: formattedMop });

      if (!isEft && (await backupOption.count()) > 0) {
        await backupOption.first().click();
      } else {
        throw new Error(
          `Invalid Payment Method: "${formattedMop}" is not supported or not available.`,
        );
      }
    }

    // 5. Check condition handling formatted MOP
    if (formattedMop.toLowerCase() === "check") {
      if (!checkNumber) {
        throw new Error(
          `Check number is missing for the selected 'check' payment method.`,
        );
      }
      const checkField = modalWindow.locator('input[name="check_number"]');
      await checkField.waitFor({ state: "visible", timeout: 5000 });
      await checkField.fill(String(checkNumber));
    }

    currentExecutionStep = "FORM_SUBMIT";
    console.log(`💰 Populating Total Cost: ${totalCost}`);
    await modalWindow
      .locator('input[name="total_cost"]')
      .fill(String(totalCost));
    await page.waitForTimeout(1000);

    const saveButton = modalWindow
      .locator(
        'button.x-btn-center:has-text("Save"), .greenButton button:has-text("Save")',
      )
      .first();
    await saveButton.waitFor({ state: "visible", timeout: 5000 });
    await saveButton.click();

    await modalWindow.waitFor({ state: "hidden", timeout: 20000 });
    await page.waitForTimeout(4000);

    // =========================================================================
    // GRID RECORD ROW VERIFICATION HANDSHAKE
    // =========================================================================
    currentExecutionStep = "GRID_VERIFICATION";
    console.log(
      `🔍 Verification Phase: Scanning grid for Vendor: "${vendorName}" & Doc #: "${docNumber}"`,
    );

    const dataTableRows = page.locator(
      ".x-grid-view table.x-grid-table tr.x-grid-row",
    );
    const totalGridRows = await dataTableRows.count();
    let submissionConfirmed = false;

    for (let i = 0; i < totalGridRows; i++) {
      const row = dataTableRows.nth(i);
      const currentVendorCellText = await row
        .locator("td.x-grid-cell")
        .nth(1)
        .innerText();
      const currentDocNumCellText = await row
        .locator("td.x-grid-cell")
        .nth(2)
        .innerText();

      const cleanedGridVendor = currentVendorCellText.trim().toLowerCase();
      const cleanedGridDocNum = currentDocNumCellText.trim().toLowerCase();

      const expectedVendor = vendorName.trim().toLowerCase();
      const expectedDocNum = docNumber.trim().toLowerCase();

      if (
        (cleanedGridVendor.includes(expectedVendor) ||
          expectedVendor.includes(cleanedGridVendor)) &&
        cleanedGridDocNum === expectedDocNum
      ) {
        submissionConfirmed = true;
        break;
      }
    }

    if (!submissionConfirmed) {
      throw new Error(
        `Invoice saved, but could not be verified in the CSO table. Please check if Document #${docNumber} exists in CSO.`,
      );
    }

    // =========================================================================
    // CAPTURE SUCCESS SNAPSHOT & UPLOAD TO CDN
    // =========================================================================
    let cdnSuccessScreenshotFilename = null;
    try {
      console.log(
        "📸 Capturing verification snapshot proof directly into RAM...",
      );
      const successBuffer = await page.screenshot({ fullPage: true });
      const originalSuccessScreenshotName = `success-inv-${siteCsoCode}-${invoiceId}-att${currentAttempt}.png`;

      console.log(
        "☁️ Uploading verification snapshot proof directly to CDN...",
      );
      cdnSuccessScreenshotFilename = await uploadBufferToCDN(
        successBuffer,
        originalSuccessScreenshotName,
      );
      console.log(
        `✅ Verification proof saved on CDN: ${cdnSuccessScreenshotFilename}`,
      );
    } catch (ssErr) {
      console.error("Failed uploading success proof to CDN:", ssErr.message);
    }

    // =========================================================================
    // PERSIST SUCCESS STATE & AUDIT LOG TO MONGO
    // =========================================================================
    console.log(`💾 Persisting database update status to: uploaded_to_cso`);

    const successLogEntry = {
      attemptNumber: currentAttempt,
      timestamp: new Date(),
      status: "uploaded_to_cso",
      errorCategory: "NONE",
      message: "Invoice successfully processed and verified in CSO table.",
      rawError: null,
      errorScreenshotFilename: cdnSuccessScreenshotFilename,
      executionStep: "SUCCESS",
    };

    const updatedInvoice = await CsoInvoice.findByIdAndUpdate(
      invoiceId,
      {
        status: "uploaded_to_cso",
        csoUploadError: null,
        $push: { logs: successLogEntry },
      },
      { new: true },
    );

    // =========================================================================
    // SEND SUCCESS NOTIFICATION TO USER & ADMIN
    // =========================================================================
    try {
      const uploader = await User.findById(updatedInvoice.submittedByMongoId);
      const recipientEmails = [];
      if (uploader && uploader.email) {
        recipientEmails.push(uploader.email);
      }
      recipientEmails.push("daksh@gen7fuel.com");

      // Resolve CSO Code to Station Name
      let resolvedStationName = updatedInvoice.siteCsoCode; // Fallback
      const locationDoc = await Location.findOne({
        csoCode: updatedInvoice.siteCsoCode,
      });
      if (locationDoc && locationDoc.stationName) {
        resolvedStationName = locationDoc.stationName;
      }

      // const io = req.app.get("io");

      await pushNotification({
        io,
        recipientEmails,
        slug: "invoice-upload-success",
        subject: `✅ Invoice Uploaded Successfully (Doc #${updatedInvoice.docNumber})`,
        fieldValues: {
          siteName: resolvedStationName, // Pushing human-readable name
          docNumber: updatedInvoice.docNumber,
          vendorName: updatedInvoice.vendorName,
          vendorCode: updatedInvoice.vendorCode,
          totalCost: updatedInvoice.totalCost.toFixed(2),
          invoiceDate: updatedInvoice.invoiceDate,
        },
        type: "system",
      });
    } catch (notifErr) {
      console.error(
        "⚠️ Failed to dispatch success notification:",
        notifErr.message,
      );
    }

    await browser.close();
    return { success: true };
  } catch (error) {
    console.error("❌ AUTOMATION EXECUTION FAULT AT RUNTIME:", error);

    // Handle Retry Phase internal control flow
    if (error.message.includes("RETRY_PHASE_1")) {
      const retryLogEntry = {
        attemptNumber: currentAttempt,
        timestamp: new Date(),
        status: "retry_phase",
        errorCategory: "RETRY_EVENT",
        message:
          "Invoice date mismatch detected on form. Auto-re-triggering date picker flow.",
        rawError: error.message,
        errorScreenshotFilename: null,
        executionStep: currentExecutionStep,
      };

      await CsoInvoice.findByIdAndUpdate(invoiceId, {
        $push: { logs: retryLogEntry },
      });

      await browser.close();
      throw error;
    }

    // =========================================================================
    // ERROR SCREENSHOT & CDN STREAMING (NO LOCAL DISK IO)
    // =========================================================================
    let cdnErrorScreenshotFilename = null;
    try {
      console.log("📸 Capturing error screenshot directly into RAM...");
      const errorBuffer = await page.screenshot({ fullPage: true });
      const originalScreenshotName = `err-inv-${siteCsoCode}-${invoiceId}-att${currentAttempt}.png`;

      console.log("☁️ Uploading error screenshot proof directly to CDN...");
      cdnErrorScreenshotFilename = await uploadBufferToCDN(
        errorBuffer,
        originalScreenshotName,
      );
      console.log(
        `✅ Diagnostic proof saved on CDN: ${cdnErrorScreenshotFilename}`,
      );
    } catch (ssErr) {
      console.error("Failed uploading error proof to CDN:", ssErr.message);
    }

    // =========================================================================
    // ERROR CLASSIFICATION ENGINE (User vs System Error)
    // =========================================================================
    let formattedUserError = error.message;
    let errorCategory = "SYSTEM_ERROR";

    const isUserError =
      error.message.includes("Vendor Code") ||
      error.message.includes("Invalid Payment Method") ||
      error.message.includes("Check number is missing") ||
      error.message.includes("could not be verified");

    if (isUserError) {
      errorCategory = "USER_ERROR";
    } else {
      if (
        error.message.includes("Timeout") ||
        error.message.includes("waiting for selector")
      ) {
        formattedUserError =
          "System Error: CStoreOffice portal responded slowly or failed to load required components. Please try again later.";
      } else if (
        error.message.includes("kc-login") ||
        error.message.includes("username")
      ) {
        formattedUserError =
          "System Error: CStoreOffice portal authentication failed or login screen was unreachable.";
      } else {
        formattedUserError = `System Error: ${error.message}`;
      }
    }

    // =========================================================================
    // APPEND ERROR AUDIT LOG ENTRY TO MONGO
    // =========================================================================
    const failureLogEntry = {
      attemptNumber: currentAttempt,
      timestamp: new Date(),
      status: "failed_cso_upload",
      errorCategory,
      message: formattedUserError,
      rawError: error.stack || error.message,
      errorScreenshotFilename: cdnErrorScreenshotFilename,
      executionStep: currentExecutionStep,
    };

    console.log(`💾 Persisting database error status and log entry...`);
    const failedInvoice = await CsoInvoice.findByIdAndUpdate(
      invoiceId,
      {
        status: "failed_cso_upload",
        csoUploadError: formattedUserError,
        $push: { logs: failureLogEntry },
      },
      { new: true },
    );

    // =========================================================================
    // SEND FAILURE NOTIFICATION TO USER & ADMIN
    // =========================================================================
    try {
      const uploader = await User.findById(failedInvoice.submittedByMongoId);
      const recipientEmails = [];
      if (uploader && uploader.email) {
        recipientEmails.push(uploader.email);
      }
      recipientEmails.push("daksh@gen7fuel.com");

      // Resolve CSO Code to Station Name
      let resolvedStationName = failedInvoice.siteCsoCode; // Fallback
      const locationDoc = await Location.findOne({
        csoCode: failedInvoice.siteCsoCode,
      });
      if (locationDoc && locationDoc.stationName) {
        resolvedStationName = locationDoc.stationName;
      }

      // const io = req.app.get("io");

      await pushNotification({
        io,
        recipientEmails,
        slug: "invoice-upload-failed",
        subject: `🚨 Upload Failed: Invoice Doc #${failedInvoice.docNumber} (Attempt #${currentAttempt})`,
        fieldValues: {
          siteName: resolvedStationName, // Pushing human-readable name
          docNumber: failedInvoice.docNumber,
          vendorName: failedInvoice.vendorName,
          vendorCode: failedInvoice.vendorCode,
          invoiceDate: failedInvoice.invoiceDate, // Added invoice date mapping
          attemptNumber: currentAttempt,
          errorMessage: formattedUserError,
        },
        type: "system",
      });
    } catch (notifErr) {
      console.error(
        "⚠️ Failed to dispatch failure notification:",
        notifErr.message,
      );
    }

    await browser.close();
    throw error;
  }
}

module.exports = { processInvoiceAutomation };
