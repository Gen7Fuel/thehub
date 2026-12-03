const express = require("express");
const multer = require("multer");
const router = express.Router();
const { getLatestCsoVendorsList } = require("../services/sqlService");
const { csoInvoiceQueue } = require("../queues/csoInvoiceQueue");
const { invoiceProcessingQueue } = require("../queues/invoiceImageUploadQueue");
const CsoInvoice = require("../models/CsoInvoice");
const Location = require("../models/Location");
const { logChange } = require("../middleware/changeLogger");
const { hasEffectiveAccess } = require("../middleware/authMiddleware");
const { getPermissionMap } = require("../utils/permissionStore");
const { MAX_PHOTO_BYTES, reviewInvoicePhoto, queueInvoicePhoto, getInvoicePhoto, prepareInvoiceImages } = require("../services/invoicePhotoUpload");
const requestSource = req => req.headers["x-action-source"] || "upload-invoice";

const receivePhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 1, fieldSize: 2048 },
}).single("photo");

function requirePhotoAccess(req, res, next) {
  const permissions = getPermissionMap();
  const allowed = ["uploadInvoice", "uploadInvoice.list"].some((permission) => {
    const id = permissions.get(permission);
    return id && hasEffectiveAccess(req.user, req.user.role, id);
  });
  if (!allowed) return res.status(403).json({ error: "Invoice upload access is required." });
  next();
}

function parsePhoto(req, res, next) {
  receivePhoto(req, res, (error) => {
    if (error?.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: "Choose a photo smaller than 50 MB." });
    }
    if (error || !req.file?.mimetype.startsWith("image/")) {
      return res.status(400).json({ error: "Choose one invoice image." });
    }
    next();
  });
}

router.post("/photos/check", requirePhotoAccess, parsePhoto, async (req, res) => {
  try {
    return res.json(await reviewInvoicePhoto(req.file, req.user._id));
  } catch (error) {
    if (error.status === 422) return res.status(422).json({ error: error.message });
    console.error("Could not check invoice photo:", error.message);
    return res.status(503).json({ error: "The photo could not be checked. Please try again." });
  }
});

router.post("/photos", requirePhotoAccess, parsePhoto, async (req, res) => {
  try {
    const upload = await queueInvoicePhoto(req.file, req.body.checkToken, req.user._id);
    return res.status(202).json(upload);
  } catch (error) {
    if (error.status === 422) return res.status(422).json({ error: error.message });
    console.error("Could not stage invoice photo:", error.message);
    return res.status(503).json({ error: "The photo could not be processed. Please try again." });
  }
});

router.get("/photos/:uploadId", requirePhotoAccess, async (req, res) => {
  try {
    const photo = await getInvoicePhoto(req.params.uploadId, req.user._id);
    if (!photo) return res.status(404).json({ error: "This photo is no longer available. Add it again." });
    return res.json(photo);
  } catch (error) {
    console.error("Could not check invoice photo upload:", error.message);
    return res.status(503).json({ error: "The photo upload could not be checked. Please try again." });
  }
});

// GET /api/invoice-upload/vendors
router.get("/vendors", async (req, res) => {
  try {
    const records = await getLatestCsoVendorsList();

    // Map MS SQL bracketed spaces/casing cleanly into clean JSON keys
    const formattedVendors = records.map((vendor) => ({
      code: vendor.VendorCode || "",
      name: vendor.VendorName || "",
    }));

    return res.json({ success: true, vendors: formattedVendors });
  } catch (err) {
    console.error("Express API error handling SQL vendor extraction:", err);
    return res
      .status(500)
      .json({ success: false, error: "Internal Server Database Error" });
  }
});

// GET /api/invoice-upload/list?siteId=...&fromDate=2026-07-21&toDate=2026-07-22
// GET /api/invoice-upload/list?siteName=...&fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
// GET /api/invoice-upload/list
// router.get("/list", async (req, res) => {
//   try {
//     const { siteName, fromDate, toDate } = req.query;
//     // Build dynamic MongoDB query object
//     const query = {};

//     // 1. Resolve siteName string to Location ObjectId if provided
//     if (siteName && siteName !== "all" && siteName.trim() !== "") {
//       // Case-insensitive regex search to avoid slight casing or whitespace mismatches
//       const targetLocation = await Location.findOne({
//         stationName: { $regex: new RegExp(`^${siteName.trim()}$`, "i") },
//       });

//       if (!targetLocation) {
//         console.warn(
//           `⚠️ [INVOICE LIST API] Location matching '${siteName}' not found in DB.`
//         );
//         return res.status(404).json({
//           success: false,
//           error: `Configured location matching '${siteName}' could not be resolved.`,
//         });
//       }
//       query.site = targetLocation._id;
//     }

//     // 2. String-based Date Range Filtering ('YYYY-MM-DD')
//     if (fromDate || toDate) {
//       query.invoiceDate = {};
//       if (fromDate) query.invoiceDate.$gte = String(fromDate).trim();
//       if (toDate) query.invoiceDate.$lte = String(toDate).trim();
//     }

//     // Query DB
//     const invoices = await CsoInvoice.find(query)
//       .populate("site", "stationName csoCode")
//       .populate("submittedByMongoId", "name email")
//       .sort({ invoiceDate: -1, createdAt: -1 });

//     return res.status(200).json({
//       success: true,
//       data: invoices,
//     });
//   } catch (err) {
//     console.error("❌ [INVOICE LIST API] Error fetching filtered invoice list:", err);
//     return res.status(500).json({
//       success: false,
//       error: "Failed to retrieve invoice records.",
//     });
//   }
// });

// Helper: Convert Frontend Base64 DataURL to Node Buffer & Extract MIME metadata
// const dataURLToBuffer = (dataurl) => {
//   const arr = dataurl.split(",");
//   const mimeMatch = arr[0].match(/:(.*?);/);
//   const mime = mimeMatch ? mimeMatch[1] : "image/png";
//   const buffer = Buffer.from(arr[1], "base64");
//   return { buffer, mime };
// };

// GET /api/invoice-upload/:id
// router.get("/:id", async (req, res) => {
//   try {
//     const { id } = req.params;

//     // Fetch invoice from MongoDB and populate site name reference
//     const invoice = await CsoInvoice.findById(id).populate("site", "stationName");

//     if (!invoice) {
//       return res.status(404).json({
//         success: false,
//         error: "Invoice not found",
//       });
//     }

//     return res.status(200).json({
//       success: true,
//       data: {
//         _id: invoice._id,
//         siteName: invoice.site?.stationName || "",
//         invoiceDate: invoice.invoiceDate,
//         vendorCode: invoice.vendorCode,
//         vendorName: invoice.vendorName,
//         docNumber: invoice.docNumber,
//         methodOfPayment: invoice.methodOfPayment,
//         checkNumber: invoice.checkNumber || "",
//         totalCost: invoice.totalCost,
//         images: invoice.images || [],
//         status: invoice.status,
//       },
//     });
//   } catch (err) {
//     console.error("Error fetching invoice details:", err);
//     return res.status(500).json({
//       success: false,
//       error: "Failed to retrieve invoice record",
//     });
//   }
// });

// Helper: Extract filename/CDN path string from ImageMetadata subdocuments
const formatInvoiceImages = (images) => {
  if (!Array.isArray(images)) return [];

  return images
    .map((img) => {
      if (typeof img === "string") return img; // Legacy plain string compatibility
      if (img && typeof img === "object") return img.name || ""; // Extract filename from subdocument
      return "";
    })
    .filter(Boolean);
};

// GET /api/invoice-upload/list
router.get("/list", async (req, res) => {
  try {
    const { siteName, fromDate, toDate } = req.query;
    const query = {};

    // 1. Resolve siteName string to Location ObjectId if provided
    if (siteName && siteName !== "all" && siteName.trim() !== "") {
      const targetLocation = await Location.findOne({
        stationName: { $regex: new RegExp(`^${siteName.trim()}$`, "i") },
      });

      if (!targetLocation) {
        console.warn(
          `⚠️ [INVOICE LIST API] Location matching '${siteName}' not found in DB.`,
        );
        return res.status(404).json({
          success: false,
          error: `Configured location matching '${siteName}' could not be resolved.`,
        });
      }
      query.site = targetLocation._id;
    }

    // 2. Date Range Filtering ('YYYY-MM-DD')
    if (fromDate || toDate) {
      query.invoiceDate = {};
      if (fromDate) query.invoiceDate.$gte = String(fromDate).trim();
      if (toDate) query.invoiceDate.$lte = String(toDate).trim();
    }

    // Fetch invoices using .lean() for fast document mapping
    const invoices = await CsoInvoice.find(query)
      .populate("site", "stationName csoCode")
      .populate("submittedByMongoId", "name email")
      .sort({ invoiceDate: -1, createdAt: -1 })
      .lean();

    // Preserve object structure so frontend receives laplacianScore & blur flag
    const formattedInvoices = invoices.map((invoice) => ({
      ...invoice,
      images: (invoice.images || []).map((img) => {
        if (typeof img === "string") {
          return { name: img, laplacianScore: null, isBlur: false };
        }
        return {
          name: img.name || img.filename || "",
          laplacianScore: img.laplacianScore ?? null,
          // Fixed: included img.isFlaggedBlur from Mongoose schema
          isBlur: img.isFlaggedBlur ?? img.isBlur ?? img.isBlurry ?? false,
        };
      }),
    }));

    return res.status(200).json({
      success: true,
      data: formattedInvoices,
    });
  } catch (err) {
    console.error(
      "❌ [INVOICE LIST API] Error fetching filtered invoice list:",
      err,
    );
    return res.status(500).json({
      success: false,
      error: "Failed to retrieve invoice records.",
    });
  }
});

// GET /api/invoice-upload/:id
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const invoice = await CsoInvoice.findById(id)
      .populate("site", "stationName")
      .lean();

    if (!invoice) {
      return res.status(404).json({
        success: false,
        error: "Invoice not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        _id: invoice._id,
        siteName: invoice.site?.stationName || "",
        invoiceDate: invoice.invoiceDate,
        vendorCode: invoice.vendorCode,
        vendorName: invoice.vendorName,
        docNumber: invoice.docNumber,
        methodOfPayment: invoice.methodOfPayment,
        checkNumber: invoice.checkNumber || "",
        totalCost: invoice.totalCost,
        // Pulls the `name` field out of each ImageMetadata object
        images: formatInvoiceImages(invoice.images),
        status: invoice.status,
      },
    });
  } catch (err) {
    console.error("Error fetching invoice details:", err);
    return res.status(500).json({
      success: false,
      error: "Failed to retrieve invoice record",
    });
  }
});

// ---------------------------------------------------------
// POST /api/invoice-upload/submit
// ---------------------------------------------------------
// router.post("/submit", async (req, res) => {
//   try {
//     const userMongoId = req.user?._id;

//     const {
//       siteName,
//       invoiceDate,
//       vendorCode,
//       vendorName,
//       docNumber,
//       methodOfPayment,
//       checkNumber,
//       totalCost,
//       invoiceImages,
//     } = req.body;

//     // Safety checks
//     if (!siteName) {
//       return res
//         .status(400)
//         .json({
//           success: false,
//           error: "Station location targeting context is required.",
//         });
//     }
//     if (!invoiceImages || invoiceImages.length === 0) {
//       return res
//         .status(400)
//         .json({
//           success: false,
//           error: "At least one invoice image is required.",
//         });
//     }
//     if (methodOfPayment === "check" && !checkNumber) {
//       return res
//         .status(400)
//         .json({
//           success: false,
//           error: "Check number is required for check payments.",
//         });
//     }

//     // Dynamic Database Lookup via unique stationName string
//     const targetLocation = await Location.findOne({ stationName: siteName });
//     if (!targetLocation) {
//       return res.status(404).json({
//         success: false,
//         error: `Configured location matching '${siteName}' could not be resolved.`,
//       });
//     }

//     const siteMongoId = targetLocation._id;
//     const targetCsoCode = targetLocation.csoCode || null;
//     const dateStringOnly = invoiceDate.split("T")[0];
//     const uploadedFilenames = [];

//     // Process and dispatch files directly through the Docker container network
//     for (let i = 0; i < invoiceImages.length; i++) {
//       const base64Str = invoiceImages[i];

//       if (base64Str.startsWith("data:")) {
//         const { buffer, mime } = dataURLToBuffer(base64Str);
//         const originalName = `inv-${vendorCode}-${docNumber}-${dateStringOnly}-${i}.png`;

//         const formData = new FormData();
//         const fileBlob = new Blob([buffer], { type: mime });
//         formData.append("file", fileBlob, originalName);

//         // 🎯 Target the new PNG conversion endpoint
//         const response = await fetch("http://cdn:5001/cdn/upload-png", {
//           method: "POST",
//           body: formData,
//         });

//         if (!response.ok) {
//           throw new Error(
//             `CDN server dropped connection with status: ${response.status}`,
//           );
//         }

//         const data = await response.json();
//         if (data.filename) {
//           uploadedFilenames.push(data.filename);
//         } else {
//           throw new Error("CDN response missing filename field.");
//         }
//       }
//     }

//     // Persist to MongoDB with early 'pending_api_upload' operational status flags
//     const newInvoice = new CsoInvoice({
//       site: siteMongoId,
//       siteCsoCode: targetCsoCode,
//       submittedByMongoId: userMongoId,
//       invoiceDate: dateStringOnly,
//       vendorCode,
//       vendorName,
//       docNumber,
//       methodOfPayment,
//       checkNumber: methodOfPayment === "check" ? checkNumber : null,
//       totalCost: Number(totalCost),
//       images: uploadedFilenames,
//       status: "pending_api_upload",
//     });

//     await newInvoice.save();

//     // 🚀 BullMQ Offloading Step: Safely buffer job details to Redis
//     console.log(
//       `📡 Offloading execution loop trace to background worker thread for Invoice: ${newInvoice._id}`,
//     );
//     await csoInvoiceQueue.add(
//       `invoice-upload-${newInvoice._id}-${Date.now()}`,
//       { invoiceId: newInvoice._id },
//       {
//         attempts: 1, // Keep single delivery attempts to avoid accidental duplicate form actions
//         removeOnComplete: true, // Auto-purge jobs from system on success to clean Redis memory profiles
//         removeOnFail: false, // Retain trace failures inside dashboard metrics for logging analysis
//       },
//     );

//     // Promptly return response to ensure standard instant page feedback
//     return res.json({
//       success: true,
//       message: "Your invoice has been submitted successfully! We are processing the upload in the background now.\nYou will be notified automatically as soon as it completes, or you can check the List page to view the current status.",
//       invoiceId: newInvoice._id,
//     });
//   } catch (err) {
//     console.error(
//       "❌ Secondary Pipeline Error: Failed uploading image asset to CDN:",
//       err,
//     );
//     return res.status(500).json({
//       success: false,
//       error: err.message || "Internal server error during upload sequence.",
//     });
//   }
// });
router.post("/submit", async (req, res) => {
  try {
    const userMongoId = req.user?._id;

    const {
      siteName,
      invoiceDate,
      vendorCode,
      vendorName,
      docNumber,
      methodOfPayment,
      checkNumber,
      totalCost,
      invoiceImages,
    } = req.body;

    // Safety checks
    if (!siteName) {
      return res.status(400).json({
        success: false,
        error: "Station location targeting context is required.",
      });
    }
    if (!Array.isArray(invoiceImages) || invoiceImages.length === 0) {
      return res.status(400).json({
        success: false,
        error: "At least one invoice image is required.",
      });
    }
    if (methodOfPayment === "check" && !checkNumber) {
      return res.status(400).json({
        success: false,
        error: "Check number is required for check payments.",
      });
    }

    // Dynamic Database Lookup via unique stationName string
    const targetLocation = await Location.findOne({ stationName: siteName });
    if (!targetLocation) {
      return res.status(404).json({
        success: false,
        error: `Configured location matching '${siteName}' could not be resolved.`,
      });
    }

    const siteMongoId = targetLocation._id;
    const targetCsoCode = targetLocation.csoCode || null;
    const dateStringOnly = invoiceDate.split("T")[0];

    const preparedImages = await prepareInvoiceImages(invoiceImages, userMongoId);

    // Persist shell document with empty images array first
    const newInvoice = new CsoInvoice({
      site: siteMongoId,
      siteCsoCode: targetCsoCode,
      submittedByMongoId: userMongoId,
      invoiceDate: dateStringOnly,
      vendorCode,
      vendorName,
      docNumber,
      methodOfPayment,
      checkNumber: methodOfPayment === "check" ? checkNumber : null,
      totalCost: Number(totalCost),
      images: [],
      status: "pending_api_upload",
    });

    await newInvoice.save();

    await logChange(req, {
      action: "create", resourceType: "invoice-upload", resourceId: newInvoice._id,
      resourceStore: "mongodb", success: true, statusCode: 200, source: requestSource(req),
      message: `Invoice ${docNumber} from ${vendorName} submitted for ${siteName} on ${dateStringOnly}`,
      before: undefined, after: newInvoice.toObject(),
    });

    // 🚀 Dispatch CDN Upload & Blur Processing Queue
    await invoiceProcessingQueue.add(
      `process-images-${newInvoice._id}-${Date.now()}`,
      {
        invoiceId: newInvoice._id,
        ...preparedImages,
        vendorCode,
        docNumber,
        invoiceDate: dateStringOnly,
      },
      {
        attempts: 2,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    // Immediate user feedback
    return res.json({
      success: true,
      message:
        "Your invoice has been submitted successfully! We are processing the upload in the background now.\nYou will be notified automatically as soon as it completes, or you can check the List page to view the current status.",
      invoiceId: newInvoice._id,
    });
  } catch (err) {
    if (err.status === 409 || err.status === 422) {
      return res.status(err.status).json({ success: false, error: err.message });
    }
    console.error("❌ Submission Error:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Internal server error during submission sequence.",
    });
  }
});

// PUT /api/invoice-upload/:id
// router.put("/:id", async (req, res) => {
//   try {
//     const { id } = req.params;
//     const userMongoId = req.user?._id;

//     const {
//       siteName,
//       invoiceDate,
//       vendorCode,
//       vendorName,
//       docNumber,
//       methodOfPayment,
//       checkNumber,
//       totalCost,
//       invoiceImages,
//     } = req.body;

//     // Safety checks
//     if (!siteName) {
//       return res.status(400).json({
//         success: false,
//         error: "Station location targeting context is required.",
//       });
//     }
//     if (!invoiceImages || invoiceImages.length === 0) {
//       return res.status(400).json({
//         success: false,
//         error: "At least one invoice image is required.",
//       });
//     }
//     if (methodOfPayment === "check" && !checkNumber) {
//       return res.status(400).json({
//         success: false,
//         error: "Check number is required for check payments.",
//       });
//     }

//     // Verify invoice exists
//     const existingInvoice = await CsoInvoice.findById(id);
//     if (!existingInvoice) {
//       return res.status(404).json({
//         success: false,
//         error: "Invoice not found.",
//       });
//     }

//     // Resolve location
//     const targetLocation = await Location.findOne({ stationName: siteName });
//     if (!targetLocation) {
//       return res.status(404).json({
//         success: false,
//         error: `Configured location matching '${siteName}' could not be resolved.`,
//       });
//     }

//     const siteMongoId = targetLocation._id;
//     const targetCsoCode = targetLocation.csoCode || null;
//     const dateStringOnly = invoiceDate.split("T")[0];
//     const finalFilenames = [];

//     // Process images: Retain existing CDN filenames and upload new Base64 assets
//     for (let i = 0; i < invoiceImages.length; i++) {
//       const imgStr = invoiceImages[i];

//       if (imgStr.startsWith("data:")) {
//         // Base64 string -> Upload to CDN container via new PNG endpoint
//         const { buffer, mime } = dataURLToBuffer(imgStr);
//         const originalName = `inv-${vendorCode}-${docNumber}-${dateStringOnly}-${i}.png`;

//         const formData = new FormData();
//         const fileBlob = new Blob([buffer], { type: mime });
//         formData.append("file", fileBlob, originalName);

//         // 🎯 Target the new PNG conversion endpoint
//         const response = await fetch("http://cdn:5001/cdn/upload-png", {
//           method: "POST",
//           body: formData,
//         });

//         if (!response.ok) {
//           throw new Error(
//             `CDN server dropped connection with status: ${response.status}`
//           );
//         }

//         const data = await response.json();
//         if (data.filename) {
//           finalFilenames.push(data.filename);
//         } else {
//           throw new Error("CDN response missing filename field.");
//         }
//       } else {
//         // Existing filename from previously saved uploads
//         finalFilenames.push(imgStr);
//       }
//     }

//     // Update document fields & reset execution status flag
//     // (Note: `logs` array is explicitly PRESERVED so subsequent runs append rather than overwrite)
//     existingInvoice.site = siteMongoId;
//     existingInvoice.siteCsoCode = targetCsoCode;
//     existingInvoice.submittedByMongoId = userMongoId || existingInvoice.submittedByMongoId;
//     existingInvoice.invoiceDate = dateStringOnly;
//     existingInvoice.vendorCode = vendorCode;
//     existingInvoice.vendorName = vendorName;
//     existingInvoice.docNumber = docNumber;
//     existingInvoice.methodOfPayment = methodOfPayment;
//     existingInvoice.checkNumber = methodOfPayment === "check" ? checkNumber : null;
//     existingInvoice.totalCost = Number(totalCost);
//     existingInvoice.images = finalFilenames;
//     existingInvoice.status = "pending_api_upload";

//     await existingInvoice.save();

//     // 🚀 Offload execution to BullMQ queue worker
//     console.log(
//       `📡 Re-offloading execution loop trace to background worker thread for Invoice: ${existingInvoice._id}`
//     );
//     await csoInvoiceQueue.add(
//       `invoice-upload-${existingInvoice._id}-${Date.now()}`,
//       { invoiceId: existingInvoice._id },
//       {
//         attempts: 1,
//         removeOnComplete: true,
//         removeOnFail: false,
//       }
//     );

//     return res.json({
//       success: true,
//       message:
//         "Your invoice has been updated and resubmitted successfully! The upload pipeline has been triggered in the background.",
//       invoiceId: existingInvoice._id,
//     });
//   } catch (err) {
//     console.error("❌ Update Route Error:", err);
//     return res.status(500).json({
//       success: false,
//       error: err.message || "Internal server error during invoice update.",
//     });
//   }
// });
router.put("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const userMongoId = req.user?._id;

    const {
      siteName,
      invoiceDate,
      vendorCode,
      vendorName,
      docNumber,
      methodOfPayment,
      checkNumber,
      totalCost,
      invoiceImages,
    } = req.body;

    // Safety checks
    if (!siteName) {
      return res.status(400).json({
        success: false,
        error: "Station location targeting context is required.",
      });
    }
    if (!Array.isArray(invoiceImages) || invoiceImages.length === 0) {
      return res.status(400).json({
        success: false,
        error: "At least one invoice image is required.",
      });
    }
    if (methodOfPayment === "check" && !checkNumber) {
      return res.status(400).json({
        success: false,
        error: "Check number is required for check payments.",
      });
    }

    // Verify invoice exists
    const existingInvoice = await CsoInvoice.findById(id);
    if (!existingInvoice) {
      return res.status(404).json({
        success: false,
        error: "Invoice not found.",
      });
    }
    const before = existingInvoice.toObject();

    // Resolve location
    const targetLocation = await Location.findOne({ stationName: siteName });
    if (!targetLocation) {
      return res.status(404).json({
        success: false,
        error: `Configured location matching '${siteName}' could not be resolved.`,
      });
    }

    const siteMongoId = targetLocation._id;
    const targetCsoCode = targetLocation.csoCode || null;
    const dateStringOnly = invoiceDate.split("T")[0];

    const preparedImages = await prepareInvoiceImages(invoiceImages, userMongoId, existingInvoice.images);

    // Update metadata immediately (logs array is explicitly preserved)
    existingInvoice.site = siteMongoId;
    existingInvoice.siteCsoCode = targetCsoCode;
    existingInvoice.submittedByMongoId =
      userMongoId || existingInvoice.submittedByMongoId;
    existingInvoice.invoiceDate = dateStringOnly;
    existingInvoice.vendorCode = vendorCode;
    existingInvoice.vendorName = vendorName;
    existingInvoice.docNumber = docNumber;
    existingInvoice.methodOfPayment = methodOfPayment;
    existingInvoice.checkNumber =
      methodOfPayment === "check" ? checkNumber : null;
    existingInvoice.totalCost = Number(totalCost);
    existingInvoice.status = "pending_api_upload";

    await existingInvoice.save();

    await logChange(req, {
      action: "update", resourceType: "invoice-upload", resourceId: existingInvoice._id,
      resourceStore: "mongodb", success: true, statusCode: 200, source: requestSource(req),
      message: `Invoice ${docNumber} from ${vendorName} updated for ${siteName} on ${dateStringOnly}`,
      before, after: existingInvoice.toObject(),
    });

    // 🚀 Dispatch CDN Upload & Blur Processing Queue
    await invoiceProcessingQueue.add(
      `process-images-update-${existingInvoice._id}-${Date.now()}`,
      {
        invoiceId: existingInvoice._id,
        ...preparedImages,
        vendorCode,
        docNumber,
        invoiceDate: dateStringOnly,
      },
      {
        attempts: 2,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    return res.json({
      success: true,
      message:
        "Your invoice has been updated successfully! Image processing is running in the background.",
      invoiceId: existingInvoice._id,
    });
  } catch (err) {
    if (err.status === 409 || err.status === 422) {
      return res.status(err.status).json({ success: false, error: err.message });
    }
    console.error("❌ Update Route Error:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Internal server error during invoice update.",
    });
  }
});

module.exports = router;
