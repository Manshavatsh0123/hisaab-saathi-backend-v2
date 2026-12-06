/**
 * customer.controller.js
 *
 * HTTP layer only. Extracts data from req, delegates to
 * customer.service.js, and returns a standard response.
 * Never contains DB queries or business logic.
 */

const { AppSuccess } = require("../utils/api-response");
const customerService = require("../services/customer.service");

// ─── Admin: create customer ───────────────────────────────────────────────────

async function createCustomer(req, res, next) {
  try {
    const result = await customerService.createCustomer(req.body, req.user.id);
    return new AppSuccess(res, {
      statusCode: 201,
      message:    "Customer created successfully",
      data:       result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: list customers ────────────────────────────────────────────────────

async function listCustomers(req, res, next) {
  try {
    const result = await customerService.listCustomers(req.query);
    return new AppSuccess(res, {
      message:    "Customers fetched successfully",
      data:       { customers: result.customers },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Admin: get customer + accounts ──────────────────────────────────────────

async function getCustomerDetails(req, res, next) {
  try {
    const result = await customerService.getCustomerById(req.params.customerId);
    return new AppSuccess(res, {
      message: "Customer fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: own profile ────────────────────────────────────────────

async function getCustomerMe(req, res, next) {
  try {
    const customer = await customerService.getMyProfile(req.user.id);
    return new AppSuccess(res, {
      message: "Customer profile fetched successfully",
      data:    { customer },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: own accounts ───────────────────────────────────────────

async function getCustomerAccounts(req, res, next) {
  try {
    // req.query.status is validated by accountsQuerySchema (optional: ACTIVE/INACTIVE)
    const result = await customerService.getMyAccounts(req.user.id, req.query);
    return new AppSuccess(res, {
      message: "Customer accounts fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: single account with summary ────────────────────────────

async function getCustomerAccountDetails(req, res, next) {
  try {
    const result = await customerService.getMyAccountDetails(
      req.user.id,
      req.params.accountId
    );
    return new AppSuccess(res, {
      message: "Account details fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: payment history for one account (paginated) ─────────────

async function getCustomerAccountPayments(req, res, next) {
  try {
    const result = await customerService.getMyAccountPaymentsPaginated(
      req.user.id,
      req.params.accountId,
      req.query
    );
    return new AppSuccess(res, {
      message:    "Payment history fetched successfully",
      data:       { account: result.account, payments: result.payments },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: single payment detail ──────────────────────────────────

async function getCustomerPaymentDetails(req, res, next) {
  try {
    const result = await customerService.getMyPaymentDetails(
      req.user.id,
      req.params.paymentId
    );
    return new AppSuccess(res, {
      message: "Payment details fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: dashboard summary ──────────────────────────────────────

async function getCustomerDashboardSummary(req, res, next) {
  try {
    const summary = await customerService.getMyDashboardSummary(req.user.id);
    return new AppSuccess(res, {
      message: "Dashboard summary fetched successfully",
      data:    { summary },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: list own notifications ──────────────────────────────────

async function getCustomerNotifications(req, res, next) {
  try {
    const result = await customerService.getMyNotifications(req.user.id, req.query);
    return new AppSuccess(res, {
      message:    "Notifications fetched successfully",
      data:       { notifications: result.notifications },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Customer portal: mark notification read ──────────────────────────────────

async function markCustomerNotificationRead(req, res, next) {
  try {
    const notification = await customerService.markMyNotificationRead(
      req.params.notificationId,
      req.user.id
    );
    return new AppSuccess(res, {
      message: "Notification marked as read",
      data:    { notification },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createCustomer,
  listCustomers,
  getCustomerDetails,
  getCustomerMe,
  getCustomerAccounts,
  getCustomerAccountDetails,
  getCustomerAccountPayments,
  getCustomerPaymentDetails,
  getCustomerDashboardSummary,
  getCustomerNotifications,
  markCustomerNotificationRead,
};
