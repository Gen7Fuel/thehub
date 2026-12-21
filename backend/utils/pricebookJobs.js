// Tracks price book pushes that run in the background.
//
// A push takes 2 to 10 minutes, so the caller starts one and asks for its state later.
// State lives in memory: after a Hub restart an unknown id answers "unknown" and the
// caller decides what to show. Only one push per site runs at a time; asking again
// while one runs returns the running one.

const KEEP = 50

function createPricebookJobs({ push, now = () => Date.now(), makeId = () => Math.random().toString(36).slice(2, 10) }) {
  const jobs = new Map()

  const prune = () => {
    while (jobs.size > KEEP) jobs.delete(jobs.keys().next().value)
  }

  function start(csoCode) {
    for (const job of jobs.values()) {
      if (job.csoCode === csoCode && job.state === 'running') return job
    }
    const job = { id: makeId(), csoCode, state: 'running', startedAt: now(), finishedAt: null, warned: false, pushed: true, error: '' }
    jobs.set(job.id, job)
    prune()
    Promise.resolve()
      .then(() => push({ csoCode }))
      .then((result) => {
        job.warned = Boolean(result?.warned)
        job.pushed = result?.pushed !== false
        job.state = 'done'
      })
      .catch((error) => {
        // Only the code is kept: error text from a page may hold private details.
        job.state = 'failed'
        job.error = error?.code || 'push_failed'
        console.error('[pricebook]', csoCode, job.error)
      })
      .finally(() => {
        job.finishedAt = now()
      })
    return job
  }

  const get = (id) => jobs.get(id) || null
  const view = (job) => ({
    id: job.id,
    csoCode: job.csoCode,
    state: job.state,
    warned: job.warned,
    pushed: job.pushed,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  })

  return { start, get, view }
}

module.exports = { createPricebookJobs }
