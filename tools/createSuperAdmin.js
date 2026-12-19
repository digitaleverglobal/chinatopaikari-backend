/**
 * Creates a superAdmin user. The password is hashed by the User model's
 * beforeCreate hook, the same way the app hashes it.
 *
 * If a user with the email already exists, nothing is changed.
 *
 * Usage:
 *   SA_EMAIL=... SA_PASSWORD=... SA_FIRST_NAME=... [SA_LAST_NAME=...] [SA_PHONE=...] \
 *     node tools/createSuperAdmin.js
 */
require("dotenv").config();

const db = require("../models");
const { ENUM_USER_ROLE } = require("../app/enums/user");

const run = async () => {
  const email = (process.env.SA_EMAIL || "").trim().toLowerCase();
  const password = process.env.SA_PASSWORD || "";
  const firstName = (process.env.SA_FIRST_NAME || "").trim();
  const lastName = (process.env.SA_LAST_NAME || "").trim() || null;
  // Phone is NOT NULL in the schema; an empty string satisfies it.
  const phone = (process.env.SA_PHONE || "").trim();

  if (!email || !password || !firstName) {
    throw new Error("SA_EMAIL, SA_PASSWORD and SA_FIRST_NAME are required.");
  }

  // models/index.js syncs the schema in the background; wait for it to finish
  // before touching the tables or closing the connection.
  await db.ready;

  const existing = await db.user.findOne({ where: { Email: email } });
  if (existing) {
    console.log(
      `User already exists (Id=${existing.Id}, role=${existing.role}). No changes made.`,
    );
    return;
  }

  const created = await db.user.create({
    FirstName: firstName,
    LastName: lastName,
    Email: email,
    Password: password,
    Phone: phone,
    role: ENUM_USER_ROLE.SUPER_ADMIN,
    status: "Active",
  });

  console.log(
    `Created superAdmin: Id=${created.Id}, email=${created.Email}, role=${created.role}`,
  );
};

run()
  .catch((err) => {
    console.error("Failed:", err.message);
    process.exitCode = 1;
  })
  .finally(() => db.sequelize.close());
