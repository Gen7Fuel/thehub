import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import mongoose from 'mongoose';
import moment from 'moment-timezone';
import { describe, expect, it, vi } from 'vitest';

const [rackId, supplierId, carrierId, firstStation, secondStation] = Array.from({ length: 5 }, (_, index) =>
  String(index + 1).padStart(24, '0'));
const orderSource = readFileSync(new URL('../routes/fuel/fuelOrderRoutes.js', import.meta.url), 'utf8');

function setUpOrders({ secondTankGrade = 'Regular', upcomingOrders = [], existingOrder, pairedOrder } = {}) {
  const routes = new Map();
  const saved = [];
  const queue = { add: vi.fn().mockResolvedValue({ id: 'draft-test' }) };
  const notificationQueue = { add: vi.fn().mockResolvedValue({ id: 'notification-test' }) };
  const detailQuery = (record) => ({
    select() { return this; },
    populate() { return this; },
    async lean() { return record; },
  });
  const lookupPair = vi.fn(filter => detailQuery(
    pairedOrder?.poNumber === filter.poNumber && pairedOrder?.splitOrderPo === filter.splitOrderPo &&
      pairedOrder.station?._id !== filter.station?.$ne ? pairedOrder : null,
  ));

  class FuelOrder {
    constructor(data) { this.data = data; this._id = data.poNumber; }
    static findOne(filter) { return typeof filter.poNumber === 'string' ? lookupPair(filter) : null; }
    static findById(id) { return id === 'order-1' ? existingOrder : detailQuery(existingOrder); }
    static find(filter) {
      const allowedStatuses = filter.currentStatus?.$in;
      const result = Promise.resolve(upcomingOrders.filter(order =>
        !allowedStatuses || allowedStatuses.includes(order.currentStatus),
      ));
      result.populate = () => result;
      return result;
    }
    async save() { saved.push(this.data); return this; }
    toObject() { return this.data; }
  }

  const lookup = (data) => ({ findById: () => ({ lean: async () => data }) });
  const grades = [
    { key: 'Dyed Premium', name: 'Premium <Blend>', sortOrder: 1 },
    { key: 'Regular', name: 'Regular', sortOrder: 2 },
    { key: 'E15', name: 'E15', sortOrder: 3 },
    { key: 'Archived Blend', name: 'Former Blend', sortOrder: 4, active: false },
  ];
  const dependencies = {
    express: { Router: () => ({
      get: (path, handler) => routes.set(path, handler),
      put: (path, handler) => routes.set(path, handler),
      post: (path, handler) => routes.set(path, handler),
    }) },
    mongoose,
    'moment-timezone': moment,
    '../../models/Location': { find: () => ({ lean: async () => [
      { _id: firstStation, stationName: 'Station A', fuelCustomerName: 'Station A' },
      { _id: secondStation, stationName: 'Station B', fuelCustomerName: 'Station B' },
    ] }) },
    '../../models/fuel/FuelStationTank': { find: () => ({ lean: async () => [
      { stationId: firstStation, grade: 'Regular' }, { stationId: firstStation, grade: 'Dyed Premium' },
      { stationId: firstStation, grade: 'Diesel' }, { stationId: secondStation, grade: secondTankGrade },
    ] }) },
    '../../models/fuel/FuelOrder': FuelOrder,
    '../../models/fuel/FuelCarrier': lookup({}),
    '../../models/fuel/FuelSupplier': lookup({ associatedRack: rackId, supplierName: 'Supplier', supplierBadges: [
      { badgeNumber: 'primary', availableGrades: ['Regular', 'Dyed Premium', 'Diesel'] },
      { badgeNumber: 'secondary', availableGrades: ['E15'] },
    ] }),
    '../../models/fuel/FuelRack': lookup({ _id: rackId, availableGrades: ['Regular', 'E15', 'Dyed Premium', 'Diesel'] }),
    '../../models/fuel/FuelGrade': { find: filter => ({
      sort: () => ({ lean: async () => grades.filter(grade => !filter.active || grade.active !== false) }),
    }) },
    '../../queues/emailQueue': { emailQueue: notificationQueue },
    '../../queues/fuelOrderDraftQueue': { fuelOrderDraftQueue: queue },
    '../../middleware/changeLogger': { logChange: async () => {} },
  };
  runInNewContext(orderSource, { require: name => dependencies[name], module: { exports: {} }, console });

  async function submit(orders, isSplit = true) {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await routes.get('/')({ body: {
      rackId, supplierId, carrierId, orders, isSplit,
      orderDate: '2026-11-20', deliveryDate: '2026-11-21', startTime: '08:00', endTime: '12:00',
    } }, res);
    return res;
  }

  async function notifyUpcoming() {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await routes.get('/notify-upcoming')({}, res);
    return res;
  }

  async function update(body) {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await routes.get('/:id')({ params: { id: 'order-1' }, body, user: { firstName: 'Test' } }, res);
    return res;
  }

  async function getSplitDetails() {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await routes.get('/:id/split')({ params: { id: firstStation } }, res);
    return res;
  }

  return { submit, saved, queue, notifyUpcoming, notificationQueue, update, getSplitDetails };
}

function order(stationId, poNumber, badgeNo, grades) {
  return { stationId, poNumber, badgeNo, customerName: poNumber, pdfBase64: 'test-pdf',
    items: grades.map(grade => ({ grade, ltrs: 1000 })) };
}

describe('Fuel order grade validation and drafts', () => {
  it('keeps stable grade keys across a two-station, two-badge order and uses catalog labels in the draft', async () => {
    const { submit, saved, queue } = setUpOrders();
    const orders = [
      order(firstStation, 'A1', 'primary', ['Regular', 'Dyed Premium']),
      order(firstStation, 'A2', 'secondary', ['E15']),
      order(secondStation, 'B1', 'primary', ['Regular']),
      order(secondStation, 'B2', 'secondary', ['E15']),
    ];

    const res = await submit(orders);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(saved.map(entry => entry.items)).toEqual(orders.map(entry => entry.items));
    expect(saved.map(({ splitStation, splitOrderPo }) => [splitStation, splitOrderPo])).toEqual([
      ['Station B', 'B1'], ['Station B', 'B2'],
      ['Station A', 'A1'], ['Station A', 'A2'],
    ]);
    const { draftPayload } = queue.add.mock.calls[0][1];
    expect(draftPayload.attachments).toHaveLength(4);
    expect(draftPayload.body.content).toContain('1K Premium &lt;Blend&gt;<br>1K Regular');
    expect(draftPayload.body.content).toContain('1K E15');
    expect(draftPayload.body.content).toContain('FOR ANY LOAD DELIVERED TO MULTIPLE STATIONS');
  });

  it('does not link a multi-badge order at one station', async () => {
    const { submit, saved } = setUpOrders();
    const res = await submit([
      order(firstStation, 'A1', 'primary', ['Regular']),
      order(firstStation, 'A2', 'secondary', ['E15']),
    ], false);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(saved).toHaveLength(2);
    expect(saved.every(entry => !entry.splitStation && !entry.splitOrderPo)).toBe(true);
  });

  it('leaves a badge load unlinked when only one station has volume for it', async () => {
    const { submit, saved } = setUpOrders();
    const res = await submit([
      order(firstStation, 'A1', 'primary', ['Regular']),
      order(firstStation, 'A2', 'secondary', ['E15']),
      order(secondStation, 'B1', 'primary', ['Regular']),
    ]);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(saved.map(entry => entry.splitOrderPo)).toEqual(['B1', undefined, 'A1']);
  });

  it('loads the linked order only when both POs point to each other', async () => {
    const existingOrder = { poNumber: 'A1', splitOrderPo: 'B1', station: { _id: firstStation } };
    const pairedOrder = { poNumber: 'B1', splitOrderPo: 'A1', station: { _id: secondStation } };
    const linked = await setUpOrders({ existingOrder, pairedOrder }).getSplitDetails();
    expect(linked.json).toHaveBeenCalledWith({ order: existingOrder, pairedOrder });

    const incomplete = await setUpOrders({
      existingOrder, pairedOrder: { ...pairedOrder, splitOrderPo: 'A2' },
    }).getSplitDetails();
    expect(incomplete.status).toHaveBeenCalledWith(404);
  });

  it.each([
    { grade: 'Diesel', badge: 'primary', station: firstStation, tank: 'Regular' },
    { grade: 'E15', badge: 'primary', station: firstStation, tank: 'Regular' },
    { grade: 'E15', badge: 'secondary', station: secondStation, tank: 'E15' },
  ])('rejects unavailable $grade on the later PO before any part of the batch is saved', async ({ grade, badge, station, tank }) => {
    const { submit, saved, queue } = setUpOrders({ secondTankGrade: tank });
    const res = await submit([order(firstStation, 'A1', 'primary', ['Regular']), order(station, 'A2', badge, [grade])]);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: expect.stringContaining(`${grade} is unavailable`) });
    expect(saved).toHaveLength(0);
    expect(queue.add).not.toHaveBeenCalled();
  });
});

it('includes E15, custom, archived and unknown grades with litres in both upcoming notifications', async () => {
  const timezone = 'America/Vancouver';
  const estimatedDeliveryDate = moment().tz(timezone).add(1, 'day').startOf('day').toDate();
  const { notifyUpcoming, notificationQueue, queue } = setUpOrders({
    upcomingOrders: [{
      currentStatus: 'In Transit',
      estimatedDeliveryDate,
      station: { timezone, province: 'British Columbia', stationName: 'Station B' },
      poNumber: 'B1',
      items: [
        { grade: 'Unknown <Grade>', ltrs: 800 },
        { grade: 'E15', ltrs: 1500 },
        { grade: 'Regular', ltrs: 2000 },
        { grade: 'Dyed Premium', ltrs: 1000 },
        { grade: 'Archived Blend', ltrs: 300 },
        { grade: 'Zero Grade', ltrs: 0 },
      ],
    }, {
      currentStatus: 'Cancelled',
      estimatedDeliveryDate,
      station: { timezone, province: 'British Columbia', stationName: 'Cancelled Station' },
      poNumber: 'C1',
      items: [{ grade: 'Regular', ltrs: 9000 }],
    }, {
      currentStatus: 'Delivered',
      estimatedDeliveryDate,
      station: { timezone, province: 'British Columbia', stationName: 'Delivered Station' },
      poNumber: 'D1',
      items: [{ grade: 'Regular', ltrs: 9000 }],
    }, {
      currentStatus: 'Created',
      estimatedDeliveryDate,
      station: { timezone, province: 'British Columbia', stationName: 'Created Station' },
      poNumber: 'E1',
      items: [{ grade: 'Regular', ltrs: 9000 }],
    }],
  });

  const res = await notifyUpcoming();
  expect(res.status).toHaveBeenCalledWith(200);
  expect(notificationQueue.add).toHaveBeenCalledTimes(2);
  expect(queue.add).not.toHaveBeenCalled();

  for (const [job, { html }] of notificationQueue.add.mock.calls) {
    expect(job).toBe('sendFuelOrderNotification');
    expect([...html.matchAll(/<b style="color: #4a5568;">([^<]+):<\/b>/g)].map(([, grade]) => grade))
      .toEqual(['Regular', 'Premium &lt;Blend&gt;', 'Regular', 'E15', 'Former Blend', 'Unknown &lt;Grade&gt;']);
    expect(html).toContain('E15:</b> ' + (1500).toLocaleString() + 'L');
    expect(html).not.toContain('Cancelled Station');
    expect(html).not.toContain('Delivered Station');
    expect(html).toContain('Created Station');
  }
});

describe('Fuel order status updates', () => {
  function existingOrder(currentStatus) {
    const data = { currentStatus, comments: [], statusHistory: [] };
    return { ...data, save: vi.fn(), toObject: () => data };
  }

  it.each(['Created', 'In Transit'])('cancels a %s order and records the reason', async status => {
    const order = existingOrder(status);
    const { update } = setUpOrders({ existingOrder: order });
    const res = await update({ currentStatus: 'Cancelled', comment: { text: '  Load withdrawn  ' } });
    expect(res.status).not.toHaveBeenCalled();
    expect(order.currentStatus).toBe('Cancelled');
    expect(order.comments).toEqual([expect.objectContaining({ text: 'Load withdrawn', author: 'Test' })]);
    expect(order.statusHistory).toEqual([expect.objectContaining({ status: 'Cancelled' })]);
    expect(order.save).toHaveBeenCalledOnce();
  });

  it.each([
    ['Delivered', 'Cancelled'],
    ['Cancelled', 'In Transit'],
  ])('rejects a status update from %s to %s', async (status, currentStatus) => {
    const order = existingOrder(status);
    const { update } = setUpOrders({ existingOrder: order });
    const res = await update({ currentStatus, comment: { text: 'Load withdrawn' } });
    expect(res.status).toHaveBeenCalledWith(409);
    expect(order.save).not.toHaveBeenCalled();
  });

  it('requires a cancellation reason', async () => {
    const order = existingOrder('In Transit');
    const { update } = setUpOrders({ existingOrder: order });
    const res = await update({ currentStatus: 'Cancelled', comment: {} });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(order.save).not.toHaveBeenCalled();
  });
});
