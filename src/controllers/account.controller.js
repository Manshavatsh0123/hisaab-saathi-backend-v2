/**
 * account.controller.js
 *
 * HTTP layer only. Delegates to account.service.js.
 */

const { AppSuccess } = require("../utils/api-response");
const accountService = require("../services/account.service");

// ─── Admin: create account for a customer ────────────────────────────────────

async function createAccount(req, res, next) {
  try {
    const account = await accountService.createAccount(
      req.params.customerId,
      req.body,
      req.user.id   // adminId for audit log
    );
    return new AppSuccess(res, {
      statusCode: 201,
      message:    "Customer account created successfully",
      data:       { account },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: account summary + payment breakdown ───────────────────────────────

async function getAccountSummary(req, res, next) {
  try {
    const result = await accountService.getAccountSummary(
      req.params.customerId,
      req.params.accountId
    );
    return new AppSuccess(res, {
      message: "Account summary fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { createAccount, getAccountSummary };
