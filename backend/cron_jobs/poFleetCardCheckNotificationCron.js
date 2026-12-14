const cron = require('../runtime/scheduler').forModule('poFleetCardCheckNotificationCron');
const { dispatchPoFleetCardCheckNotifications } = require('../services/poFleetCardCheckNotifications');

cron.schedule('* * * * *', () => dispatchPoFleetCardCheckNotifications(), { timezone: 'UTC', noOverlap: true });
