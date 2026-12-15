const currency = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' })

export const formatCashAccountMoney = (cents: string) => currency.format(Number(cents) / 100)

export function parseCashAccountMoney(input: string) {
  const amount = input.trim()
  if (!/^-?\d+(\.\d{1,2})?$/.test(amount)) throw new Error('Enter a dollar amount with up to two decimal places.')
  const cents = Math.round(Number(amount) * 100)
  if (!Number.isSafeInteger(cents)) throw new Error('This amount is too large.')
  return cents
}
