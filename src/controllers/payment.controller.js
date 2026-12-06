/**
 * payment.controller.js
 *
 * HTTP layer only. Delegates to payment.service.js.
 */

const { AppSuccess } = require("../utils/api-response");
const paymentService = require("../services/payment.service");

// ─── Admin: add collection (immediately APPROVED) ─────────────────────────────

async function addAdminCollection(req, res, next) {
  try {
    const { customerId, accountId } = req.params;
    const idempotencyKey = req.headers["idempotency-key"];

    const result = await paymentService.addAdminCollection(
      customerId,
      accountId,
      req.body,
      req.user.id,
      idempotencyKey
    );

    return new AppSuccess(res, {
      statusCode: result.duplicate ? 200 : 201,
      message:    result.duplicate ? "Collection already submitted" : "Collection added successfully",
      data:       { duplicate: result.duplicate, payment: result.payment },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: payment history for one account ───────────────────────────────────

async function getPaymentHistory(req, res, next) {
  try {
    const result = await paymentService.getPaymentHistory(
      req.params.customerId,
      req.params.accountId
    );
    return new AppSuccess(res, {
      message: "Payment history fetched successfully",
      data:    { account: result.account, count: result.payments.length, payments: result.payments },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: list all collections (paginated, filterable) ──────────────────────

async function getAdminCollections(req, res, next) {
  try {
    const result = await paymentService.getAdminCollections(req.query);
    return new AppSuccess(res, {
      message:    "Collections fetched successfully",
      data:       { collections: result.collections },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: single collection detail ──────────────────────────────────────────

async function getAdminCollectionDetails(req, res, next) {
  try {
    const collection = await paymentService.getAdminCollectionDetails(req.params.paymentId);
    return new AppSuccess(res, {
      message: "Collection details fetched successfully",
      data:    { collection },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  addAdminCollection,
  getPaymentHistory,
  getAdminCollections,
  getAdminCollectionDetails,
};
