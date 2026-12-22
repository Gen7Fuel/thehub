const cron = require('../runtime/scheduler').forModule('documentationArchiveCleanupCron');
const { runDocumentationArchiveCleanup, zone } = require('../services/documentationArchiveCleanup');

cron.schedule('0 3 1,15 * *', (context) => runDocumentationArchiveCleanup(undefined, context?.date), { timezone: zone });
