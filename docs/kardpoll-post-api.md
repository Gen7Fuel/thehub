# Submit a Kardpoll report

Send a JSON object to `POST /api/cash-rec/kardpoll` on the Hub. Include a valid Hub JWT in the `Authorization: Bearer <token>` header and set `Content-Type: application/json`.

## Request fields

| Field | Type | Behavior |
| --- | --- | --- |
| `site` | String | Required. Use the Hub site name. |
| `date` | String | Required. Use `YYYY-MM-DD`. |
| `csoCode` | String | Optional. Send the location's CSO code as a nonblank string. |
| `litresSold` | Number | Report-wide litres sold. Defaults to zero and is rounded to two decimal places. |
| `sales` | Number | Report-wide sales in dollars. Defaults to zero and is rounded to two decimal places. |
| `ar` | Number | Report-wide accounts receivable in dollars. Defaults to zero and is rounded to two decimal places. |
| `ar_rows` | Array of objects | Accounts receivable detail. Defaults to an empty array. Each row has string fields `customer` and `card` and numeric fields `amount`, `quantity`, and `price_per_litre`. |
| `gradeClassification` | Array of objects | Optional fuel grade breakdown. Send one object per grade. |

Each grade object requires a nonblank string `grade` and finite JSON numbers for `litersSold` and `salesDollar`. Use the exact spelling `litresSold` for the report total and `litersSold` inside each grade object. Send the report totals alongside the breakdown. The server stores the supplied grade figures without recalculating the report totals.

## Example

```bash
curl -X POST "$HUB_BASE_URL/api/cash-rec/kardpoll" \
  -H "Authorization: Bearer $HUB_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @kardpoll-report.json
```

Save this example body as `kardpoll-report.json`.

```json
{
  "site": "Rankin",
  "csoCode": "30900",
  "date": "2026-12-04",
  "litresSold": 1500,
  "sales": 2400,
  "ar": 0,
  "ar_rows": [],
  "gradeClassification": [
    { "grade": "Regular", "litersSold": 1000, "salesDollar": 1550 },
    { "grade": "Diesel", "litersSold": 500, "salesDollar": 850 }
  ]
}
```

## Updates and responses

The endpoint identifies a report by `site` and `date`. Sending an existing pair updates its report totals and accounts receivable rows, so include those fields when resubmitting a report.

- Send `gradeClassification` to replace the entire breakdown. Send `[]` to clear it.
- Omit `gradeClassification` to preserve a saved breakdown. New reports default to an empty array when the field is omitted.
- Omit `csoCode` to preserve the saved code on an update. The endpoint still identifies reports by `site` and `date`.
- Both create and update return HTTP `200` with `saved: true` and the saved `report`. An update also returns `upserted: true`.
- HTTP `400` with an `error` message indicates a missing site or date, invalid date format, invalid CSO code, or invalid grade breakdown. HTTP `500` indicates a save failure.

