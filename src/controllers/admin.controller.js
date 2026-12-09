/**
 * admin.controller.js
 *
 * HTTP layer only. Delegates to admin.service.js.
 */

const { AppSuccess } = require("../utils/api-response");
const adminService = require("../services/admin.service");
const auditService = require("../services/audit.service");

// ─── Approve a PENDING collection ────────────────────────────────────────────

async function approveAdminCollection(req, res, next) {
  try {
    const payment = await adminService.approveCollection(req.params.paymentId, req.user.id);
    return new AppSuccess(res, {
      message: "Payment approved successfully",
      data:    { payment },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Reject a PENDING collection ─────────────────────────────────────────────

async function rejectAdminCollection(req, res, next) {
  try {
    const payment = await adminService.rejectCollection(
      req.params.paymentId,
      req.user.id,
      req.body.rejection_reason
    );
    return new AppSuccess(res, {
      message: "Payment rejected successfully",
      data:    { payment },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Reverse an APPROVED collection ──────────────────────────────────────────

async function reversePayment(req, res, next) {
  try {
    const payment = await adminService.reverseCollection(
      req.params.paymentId,
      req.user.id,
      req.body.reversal_reason
    );
    return new AppSuccess(res, {
      message: "Payment reversed successfully",
      data:    { payment },
    });
  } catch (err) {
    next(err);
  }
}

// ─── List staff ───────────────────────────────────────────────────────────────

async function getAdminStaff(req, res, next) {
  try {
    const result = await adminService.listStaff(req.query);
    return new AppSuccess(res, {
      message:    "Staff fetched successfully",
      data:       { staff: result.staff },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Single staff detail ──────────────────────────────────────────────────────

async function getAdminStaffDetails(req, res, next) {
  try {
    const staff = await adminService.getStaffDetails(req.params.staffId);
    return new AppSuccess(res, {
      message: "Staff details fetched successfully",
      data:    { staff },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Update staff status ──────────────────────────────────────────────────────

async function updateAdminStaffStatus(req, res, next) {
  try {
    const staff = await adminService.updateStaffStatus(
      req.params.staffId,
      req.body.status,
      req.user.id        // pass adminId for audit log
    );
    const isActive = staff.status === "ACTIVE";
    return new AppSuccess(res, {
      message: isActive ? "Staff activated successfully" : "Staff deactivated successfully",
      data:    { staff },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Dashboard summary ────────────────────────────────────────────────────────

async function getAdminDashboardSummary(req, res, next) {
  try {
    const summary = await adminService.getDashboardSummary();
    return new AppSuccess(res, {
      message: "Dashboard summary fetched successfully",
      data:    { summary },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Recent collections feed ──────────────────────────────────────────────────

async function getAdminRecentCollections(req, res, next) {
  try {
    const collections = await adminService.getRecentCollections(req.query.limit);
    return new AppSuccess(res, {
      message: "Recent collections fetched successfully",
      data:    { collections },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Recent notifications feed ────────────────────────────────────────────────

async function getAdminRecentNotifications(req, res, next) {
  try {
    const notifications = await adminService.getRecentNotifications(req.query.limit);
    return new AppSuccess(res, {
      message: "Recent notifications fetched successfully",
      data:    { notifications },
    });
  } catch (err) {
    next(err);
  }
}

// ─── Reset staff password ─────────────────────────────────────────────────────

async function resetStaffPassword(req, res, next) {
  try {
    const result = await adminService.resetStaffPassword(
      req.params.staffId,
      req.body.new_password,
      req.user.id
    );
    return new AppSuccess(res, {
      message: "Staff password reset successfully. Existing sessions will expire within 1 hour.",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Reset customer password ──────────────────────────────────────────────────

async function resetCustomerPassword(req, res, next) {
  try {
    const result = await adminService.resetCustomerPassword(
      req.params.customerId,
      req.body.new_password,
      req.user.id
    );
    return new AppSuccess(res, {
      message: "Customer password reset successfully. Existing sessions will expire within 1 hour.",
      data:    result,
    });
  } catch (err) {
    next(err);
  }
}

// ─── Audit log history ────────────────────────────────────────────────────────

async function getAuditHistory(req, res, next) {
  try {
    const result = await auditService.getAuditLogs(req.query);
    return new AppSuccess(res, {
      message:    "Audit logs fetched successfully",
      data:       { logs: result.logs },
      pagination: result.pagination,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  approveAdminCollection,
  rejectAdminCollection,
  reversePayment,
  getAdminStaff,
  getAdminStaffDetails,
  updateAdminStaffStatus,
  getAdminDashboardSummary,
  getAdminRecentCollections,
  getAdminRecentNotifications,
  resetStaffPassword,
  resetCustomerPassword,
  getAuditHistory,
};
