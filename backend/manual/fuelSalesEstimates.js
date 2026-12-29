const { getManualAction, parseManualParams } = require('../runtime/cronManualActions');

const JOB_KEY = 'fuel-sales-estimates';
const USAGE = 'Usage: node manual/fuelSalesEstimates.js YYYY-MM-DD YYYY-MM-DD';

async function main(args) {
  if (args.length !== 2) {
    console.error(USAGE);
    return 1;
  }

  let params;
  try {
    params = parseManualParams(getManualAction(JOB_KEY), { fromDate: args[0], toDate: args[1] });
  } catch (error) {
    console.error(error.message);
    return 1;
  }

  require('dotenv').config();
  const mongoose = require('mongoose');
  const connectDB = require('../config/db');
  const { executeRun, reserveManualRun } = require('../runtime/cronRuns');
  const { runFuelSalesEstimates } = require('../services/fuelSalesEstimates');
  try {
    await connectDB();
    const run = await reserveManualRun({ jobKey: JOB_KEY, params, trigger: 'cli' });
    const { result, status } = await executeRun(run, () => runFuelSalesEstimates(params));
    console.log(JSON.stringify({ runId: String(run._id), status, ...result }));
    return status === 'failed' || status === 'partial' ? 1 : 0;
  } catch (error) {
    if (error.status === 409) console.error('Fuel sales estimates already has an active run.');
    else if (error.status === 503) console.error('Start the Hub scheduler to register Fuel sales estimates before running it manually.');
    else console.error('Fuel sales estimate run failed.', error.code || error.name);
    return 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => {
    process.exitCode = code;
  }).catch(error => {
    console.error('Fuel sales estimate runner stopped.', error.code || error.name);
    process.exitCode = 1;
  });
}
