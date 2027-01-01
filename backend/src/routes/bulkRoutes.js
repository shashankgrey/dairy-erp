const express = require('express');
const router = express.Router();
const c = require('../controllers/bulkController');
const s = require('../validation/bulkSchemas');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const asyncHandler = require('../middleware/asyncHandler');

router.use(requireAuth);

router.get('/products', asyncHandler(c.listProducts));
router.get('/clients', asyncHandler(c.listClients));
router.post('/clients', validate(s.clientSchema), asyncHandler(c.createClient));
router.put('/clients/:id', validate(s.clientSchema), asyncHandler(c.updateClient));
router.get('/clients/:id/statement', validate(s.rangeSchema, 'query'), asyncHandler(c.getStatement));
router.get('/clients/:id/rates', asyncHandler(c.getRates));
router.put('/clients/:id/rates/:productId', validate(s.rateSchema), asyncHandler(c.setRate));
router.get('/entries', validate(s.rangeSchema, 'query'), asyncHandler(c.getDay));
router.post('/bills', validate(s.billSchema), asyncHandler(c.createBill));
router.post('/bills/:id/cancel', asyncHandler(c.cancelBill));
router.post('/payments', validate(s.paymentSchema), asyncHandler(c.createPayment));
router.post('/payments/:id/cancel', asyncHandler(c.cancelPayment));

module.exports = router;
