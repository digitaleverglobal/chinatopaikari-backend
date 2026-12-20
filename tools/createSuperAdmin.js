/**
 * Creates a superAdmin user, or promotes an existing user (matched by Email)
 * to superAdmin and resets their password. Credentials come from environment
 * variables so they never get written to a file.
 *
 * Required env:
 *   SA_EMAIL     login email
 *   SA_PASSWORD  login password (hashed by the User model hook)
 * Optional env:
 *   SA_FIRST_NAME (default "Super"), SA_LAST_NAME (default "Admin"),
 *   SA_PHONE (default "0000000000", Phone is required by the model)
 *
 * Usage:
 *   SA_EMAIL=you@example.com SA_PASSWORD='...' node tools/createSuperAdmin.js
 */
require("dotenv").config();

const db = require("../models");
const { ENUM_USER_ROLE } = require("../app/enums/user");

async function main() {
  const email = (process.env.SA_EMAIL || "").trim();
  const password = process.env.SA_PASSWORD || "";

  if (!email || !password) {
    throw new Error("SA_EMAIL and SA_PASSWORD must both be set.");
  }

  await db.ready;
  const User = db.user;

  const existing = await User.findOne({ where: { Email: email } });

  if (existing) {
    existing.role = ENUM_USER_ROLE.SUPER_ADMIN;
    existing.status = "Active";
    existing.Password = password; // beforeUpdate hook hashes it
    await existing.save();
    console.log(`UPDATE  "${email}" promoted to superAdmin (id ${existing.Id})`);
  } else {
    const created = await User.create({
      FirstName: process.env.SA_FIRST_NAME || "Super",
      LastName: process.env.SA_LAST_NAME || "Admin",
      Email: email,
      Password: password, // beforeCreate hook hashes it
      Phone: process.env.SA_PHONE || "0000000000",
      role: ENUM_USER_ROLE.SUPER_ADMIN,
      status: "Active",
    });
    console.log(`ADD     "${email}" created as superAdmin (id ${created.Id})`);
  }

  process.exit(0);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
