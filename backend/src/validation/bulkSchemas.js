const { z } = require('zod');

const money = z.coerce.number().positive().max(10000000).multipleOf(0.01);
const text = z.string().trim().max(200);
const date = z.iso.date();

const clientSchema = z.object({
  name: text.min(1),
  mobile: text.default(''),
  address: text.default(''),
  pay_mode: z.enum(['cash', 'account']),
  opening_due: z.coerce.number().min(0).max(10000000).default(0),
  active: z.boolean().default(true),
  // Agreed prices, taken when the client is added.
  rates: z.array(z.object({ product_id: z.coerce.number().int().positive(), rate: money })).max(500).default([]),
});
const rateSchema = z.object({ rate: money.nullable() });
const billSchema = z.object({
  client_id: z.coerce.number().int().positive(),
  bill_date: date,
  pay_mode: z.enum(['cash', 'account']),
  items: z.array(z.object({
    product_id: z.coerce.number().int().positive(),
    quantity: money,
  })).min(1).max(100),
});
const paymentSchema = z.object({
  client_id: z.coerce.number().int().positive(),
  amount: money,
  pay_date: date,
  method: z.enum(['cash', 'upi', 'bank']),
});
const rangeSchema = z.object({ from: date, to: date });

module.exports = { clientSchema, rateSchema, billSchema, paymentSchema, rangeSchema };
