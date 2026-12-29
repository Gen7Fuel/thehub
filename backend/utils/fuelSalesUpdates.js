const { Types } = require('mongoose');

function mergeSalesData(incoming, remainingRows) {
  const grades = incoming.map(({ grade }) => grade);
  return {
    $let: {
      vars: {
        existing: { $ifNull: ['$salesData', []] },
        incoming: { $literal: incoming },
      },
      in: {
        $concatArrays: [
          {
            $map: {
              input: '$$incoming',
              as: 'next',
              in: {
                $let: {
                  vars: {
                    previous: {
                      $first: {
                        $filter: {
                          input: '$$existing',
                          as: 'row',
                          cond: { $eq: ['$$row.grade', '$$next.grade'] },
                        },
                      },
                    },
                  },
                  in: {
                    $mergeObjects: [
                      '$$previous',
                      '$$next',
                      { _id: { $ifNull: ['$$previous._id', '$$next._id'] } },
                    ],
                  },
                },
              },
            },
          },
          remainingRows({
            $filter: {
              input: '$$existing',
              as: 'row',
              cond: { $not: [{ $in: ['$$row.grade', { $literal: grades }] }] },
            },
          }),
        ],
      },
    },
  };
}

function actualFuelSalesUpdate(salesData, metadata) {
  return [{
    $set: {
      ...Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, { $literal: value }])),
      salesData: mergeSalesData(
        salesData.map(row => ({ ...row, _id: new Types.ObjectId() })),
        remaining => ({
          $map: {
            input: {
              $filter: {
                input: remaining,
                as: 'row',
                cond: { $ne: [{ $type: '$$row.estVolume' }, 'missing'] },
              },
            },
            as: 'row',
            in: { $unsetField: { field: 'volume', input: '$$row' } },
          },
        }),
      ),
    },
  }];
}

function estimatedFuelSalesUpdate(estimates, { clearLegacyLiveFlag = false } = {}) {
  const fields = {
    salesData: mergeSalesData(
      Object.entries(estimates).map(([grade, estVolume]) => ({ _id: new Types.ObjectId(), grade, estVolume })),
      remaining => remaining,
    ),
  };

  if (clearLegacyLiveFlag) {
    // The old estimator marked forecast-only records live. Actual sales
    // writes set a weekday or fetch metadata, even when POS returns no sales.
    const existingRows = { $ifNull: ['$salesData', []] };
    fields.isLive = {
      $cond: [
        {
          $and: [
            { $eq: ['$isLive', true] },
            { $eq: [{ $type: '$dayOfWeek' }, 'missing'] },
            { $eq: [{ $type: '$lastFetchedAt' }, 'missing'] },
            { $eq: [{ $type: '$lastTransactionAt' }, 'missing'] },
            { $gt: [{ $size: existingRows }, 0] },
            {
              $allElementsTrue: [{
                $map: {
                  input: existingRows,
                  as: 'row',
                  in: {
                    $and: [
                      { $isNumber: '$$row.estVolume' },
                      { $eq: [{ $type: '$$row.volume' }, 'missing'] },
                    ],
                  },
                },
              }],
            },
          ],
        },
        '$$REMOVE',
        '$isLive',
      ],
    };
  }
  return [{
    $set: fields,
  }];
}

module.exports = { actualFuelSalesUpdate, estimatedFuelSalesUpdate };
