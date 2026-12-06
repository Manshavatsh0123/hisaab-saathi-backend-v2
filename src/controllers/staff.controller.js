/**
 * staff.controller.js
 *
 * HTTP layer only. Delegates to staff.service.js.
 */

const { AppSuccess } = require("../utils/api-response");
const staffService = require("../services/staff.service");

// ─── Admin: create staff member ───────────────────────────────────────────────

async function createStaff(req, res, next) {
  try {
    const staff = await staffService.createStaff(req.body, req.user.id);
    return new AppSuccess(res, {
      statusCode: 201,
      message:    "Staff created successfully",
      data:       { staff },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: search customers ──────────────────────────────────────────────────

async function getStaffCustomers(req, res, next) {
  try {
    const result = await staffService.listStaffCustomers(req.query);
    return new AppSuccess(res, {
      message:    "Customers fetched successfully",
      data:       { customers: result.customers },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: view one customer ─────────────────────────────────────────────────

async function getStaffCustomerDetails(req, res, next) {
  try {
    const result = await staffService.getStaffCustomerDetails(req.params.customerId);
    return new AppSuccess(res, {
      message: "Customer details fetched successfully",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: submit collection (PENDING) ───────────────────────────────────────

async function submitStaffCollection(req, res, next) {
  try {
    const idempotencyKey = req.headers["idempotency-key"];
    const result = await staffService.submitStaffCollection(
      req.body,
      req.user.id,
      idempotencyKey
    );
    return new AppSuccess(res, {
      statusCode: result.duplicate ? 200 : 201,
      message:    result.duplicate
        ? "Duplicate request — original collection returned"
        : result.notificationCreated
          ? "Collection submitted successfully"
          : "Collection submitted successfully, but admin notification could not be created",
      data: {
        payment:              result.payment,
        notification_created: result.notificationCreated,
        duplicate:            result.duplicate,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: list own collections ──────────────────────────────────────────────

async function getStaffCollections(req, res, next) {
  try {
    const result = await staffService.listStaffCollections(req.user.id, req.query);
    return new AppSuccess(res, {
      message:    "Collections fetched successfully",
      data:       { collections: result.collections },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: detail of one own collection ─────────────────────────────────────

async function getStaffCollectionDetails(req, res, next) {
  try {
    const collection = await staffService.getStaffCollectionDetails(
      req.params.paymentId,
      req.user.id
    );
    return new AppSuccess(res, {
      message: "Collection details fetched successfully",
      data:    { collection },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: dashboard summary ─────────────────────────────────────────────────
// Counts + amounts scoped to this staff member (created_by = req.user.id).
// PENDING is never added to the approved total; REVERSED is shown separately.

async function getStaffDashboardSummary(req, res, next) {
  try {
    const summary = await staffService.getStaffDashboardSummary(req.user.id);
    return new AppSuccess(res, {
      message: "Dashboard summary fetched successfully",
      data:    { summary },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Staff: dashboard recent collections ──────────────────────────────────────

async function getStaffRecentCollections(req, res, next) {
  try {
    const collections = await staffService.getStaffRecentCollections(
      req.user.id,
      req.query.limit
    );
    return new AppSuccess(res, {
      message: "Recent collections fetched successfully",
      data:    { collections },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createStaff,
  getStaffCustomers,
  getStaffCustomerDetails,
  submitStaffCollection,
  getStaffCollections,
  getStaffCollectionDetails,
  getStaffDashboardSummary,
  getStaffRecentCollections,
};
