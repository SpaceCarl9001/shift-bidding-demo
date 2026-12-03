// Workforce reports, kept in one server function so the app stays within Vercel's function limit.
// Body { report: "pto" (the default) | "shrinkage" | "otcontest" | "lead" | "pending", ...the report's own fields }:
//   pto       -> lib/ptoCapacity.js  (PTO Capacity page)
//   shrinkage -> lib/shrinkage.js    (Shrinkage page)
//   otcontest -> lib/otContest.js    (OT Contest page)
//   lead      -> lib/teamLeadApi.js  (Team Lead page)
//   pending   -> lib/pendingPto.js   (pending PTO requests, under PTO Capacity)
// Each report checks the session and permissions itself.
// Required env vars: ASSEMBLED_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY (admins: the admins table and/or ADMIN_EMAILS)

const ptoCapacity = require("../lib/ptoCapacity");
const shrinkage = require("../lib/shrinkage");
const otContest = require("../lib/otContest");
const teamLead = require("../lib/teamLeadApi");
const pendingPto = require("../lib/pendingPto");
const REPORTS = { shrinkage, otcontest: otContest, lead: teamLead, pending: pendingPto };

module.exports = async function handler(req, res) {
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  return (REPORTS[body && body.report] || ptoCapacity)(req, res);
};
