const { Op } = require("sequelize");
const paginationHelpers = require("../../../helpers/paginationHelper");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const {
  SCRATCH_CARD_STATUSES,
  SCRATCH_CARD_CLAIM_TYPES,
} = require("./scratchCard.constants");
const { generateReferenceCode, normalizeReferenceCode } = require("./scratchCard.reference");
const { DELIVERY_AREAS, effectiveArea, getDeliveryCharges, chargeFor } = require("./scratchCard.delivery");
const ScratchCard = () => db.scratchCard;
const { normalizeCrossProducts } = require("./scratchCard.crossProducts");
const { withCrossProductPrices } = require("./scratchCard.pricing");
const { prizeNames } = require("./scratchCard.prizes");

const PHONE_PATTERN = /^01\d{9}$/;
// The admin list lets staff pick up to this many rows per page (the shared
// pagination helper stops at 100).
const MAX_PAGE_SIZE = 5000;

const countClaimsForPhone = (phone) => ScratchCard().count({ where: { phone } });

// Lets the storefront warn about an earlier claim before the card image is uploaded.
const checkPhone = async (phone) => {
  const normalized = String(phone || "").trim();
  if (!PHONE_PATTERN.test(normalized)) throw new ApiError(400, "Invalid phone number");
  return { claimed: (await countClaimsForPhone(normalized)) > 0 };
};

// Public tracking by phone. Returns only what the customer needs to follow a
// claim; name, address and card image stay private, and the admin note is
// shown only on a rejected card as the reason.
const trackByPhone = async (phone) => {
  const normalized = String(phone || "").trim();
  if (!PHONE_PATTERN.test(normalized)) throw new ApiError(400, "Invalid phone number");
  const rows = await ScratchCard().findAll({
    where: { phone: normalized },
    attributes: ["Id", "referenceCode", "prize", "status", "claimType", "courier", "trackingCode", "note", "createdAt", "updatedAt"],
    order: [["createdAt", "DESC"]],
  });
  return rows.map((row) => {
    const { note, ...rest } = row.get({ plain: true });
    return { ...rest, note: rest.status === "Rejected" && note ? note : null };
  });
};

const claimFields = (data) => {
  const fullName = String(data.fullName || "").trim();
  const phone = String(data.phone || "").trim();
  const address = String(data.address || "").trim();
  const prize = String(data.prize || "").trim();

  if (!fullName || !phone || !address || !prize) {
    throw new ApiError(400, "Full name, phone, address and prize are required");
  }
  if (!PHONE_PATTERN.test(phone)) throw new ApiError(400, "Invalid phone number");
  // Pathao rejects shorter delivery addresses.
  if (address.length < 10) throw new ApiError(400, "পুরো ঠিকানা লিখুন (গ্রাম/এলাকা, থানা, জেলা) — কমপক্ষে ১০ অক্ষর");
  if (prize.length > 64) throw new ApiError(400, "Prize name is too long");
  return { fullName, phone, address, prize };
};

// A clash on the unique reference code is very unlikely; just draw a new one.
const createWithReference = async (values) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await ScratchCard().create({ ...values, referenceCode: generateReferenceCode() });
    } catch (error) {
      if (error.name !== "SequelizeUniqueConstraintError" || attempt >= 4) throw error;
    }
  }
};

// A phone's cards stay with one agent, so a new card goes to whoever has its earlier
// cards, unless that agent is no longer active.
const inheritedAssignment = async (phone) => {
  const earlier = await ScratchCard().findOne({
    where: { phone, assignedAgentId: { [Op.ne]: null } },
    attributes: ["assignedAgentId", "assignedById"],
    order: [["assignedAt", "DESC"]],
  });
  if (!earlier) return {};
  const agent = await db.user.findOne({ where: { [Op.and]: [{ Id: earlier.assignedAgentId }, activeAgentsWhere] } });
  if (!agent) return {};
  return {
    assignedAgentId: agent.Id,
    assignedAgentName: displayName(agent),
    assignedById: earlier.assignedById,
    assignedAt: new Date(),
  };
};

// Staff entering a claim by hand (e.g. taken over the phone). The card image
// is optional, and a phone that already claimed simply gets a repeat claim.
const createByStaff = async (data, file, user) => {
  const fields = claimFields(data);
  const note = String(data.note || "").trim() || null;
  const previousClaims = await countClaimsForPhone(fields.phone);
  return createWithReference({
    ...fields,
    image: file ? file.filename : "",
    note,
    claimType: previousClaims > 0 ? "repeat" : "first",
    // An agent's list only shows their own claims, so they keep what they enter.
    ...(isAgent(user)
      ? { assignedAgentId: user.Id, assignedAgentName: displayName(user), assignedById: user.Id, assignedAt: new Date() }
      : previousClaims > 0 ? await inheritedAssignment(fields.phone) : {}),
  });
};

const submit = async (data, file) => {
  const { fullName, phone, address, prize } = claimFields(data);
  if (!file) throw new ApiError(400, "Scratch card image is required");

  // A phone that already claimed may only submit again through the
  // "another card" form, and that claim is kept apart for verification.
  const previousClaims = await countClaimsForPhone(phone);
  const isAdditional = String(data.additional || "") === "true";
  if (previousClaims > 0 && !isAdditional) {
    throw new ApiError(409, "This phone number has already claimed a scratch card prize");
  }

  return createWithReference({
    fullName,
    phone,
    address,
    prize,
    image: file.filename,
    claimType: previousClaims > 0 ? "repeat" : "first",
    ...(previousClaims > 0 ? await inheritedAssignment(phone) : {}),
  });
};

// Earlier claims from the same phones, so a repeat claim can be checked
// against what that customer already received.
const attachPreviousClaims = async (rows) => {
  const phones = [...new Set(rows.map((row) => row.phone))];
  if (!phones.length) return rows;
  const claims = await ScratchCard().findAll({
    where: { phone: { [Op.in]: phones } },
    attributes: ["Id", "phone", "prize", "status", "claimType", "createdAt"],
    order: [["createdAt", "ASC"]],
  });
  return rows.map((row) => {
    const plain = row.get({ plain: true });
    plain.previousClaims = claims
      .filter((claim) => claim.phone === row.phone && claim.createdAt < row.createdAt)
      .map((claim) => claim.get({ plain: true }));
    return plain;
  });
};

// Admin date filters arrive as "YYYY-MM-DD" and mean whole days in
// Bangladesh time, whatever timezone the server runs in.
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const dayRange = (column, from, to) => {
  const range = {};
  if (from) {
    if (!DATE_PATTERN.test(from)) throw new ApiError(400, "Invalid date");
    range[Op.gte] = new Date(`${from}T00:00:00.000+06:00`);
  }
  if (to) {
    if (!DATE_PATTERN.test(to)) throw new ApiError(400, "Invalid date");
    range[Op.lte] = new Date(`${to}T23:59:59.999+06:00`);
  }
  return from || to ? { [column]: range } : null;
};

// Every staff role except admin/superAdmin/leader can be assigned claims and
// works as an agent. Leaders see every claim like an admin but cannot assign.
// "user" is the storefront customer role, never an agent.
const NON_AGENT_ROLES = ["superadmin", "admin", "leader", "user"];
const normalizedRole = (user) => String(user?.role || "").trim().toLowerCase();
const isAgent = (user) => !NON_AGENT_ROLES.includes(normalizedRole(user));
const isCustomer = (user) => normalizedRole(user) === "user";
// An AgentPro ("AgentPro", "agent_pro", "Agent-Pro"...) is an agent who can also
// edit cards not assigned to them.
const isAgentPro = (user) => normalizedRole(user).replace(/[^a-z]/g, "") === "agentpro";

const displayName = (user) =>
  [user.FirstName, user.LastName].filter(Boolean).join(" ").trim() || user.Email || user.Phone || `User ${user.Id}`;

const activeAgentsWhere = {
  [Op.and]: [
    db.sequelize.where(db.sequelize.fn("LOWER", db.sequelize.fn("TRIM", db.sequelize.col("role"))), { [Op.notIn]: NON_AGENT_ROLES }),
    db.sequelize.where(db.sequelize.fn("LOWER", db.sequelize.col("status")), "active"),
  ],
};

const getAgents = async () => {
  const agents = await db.user.findAll({
    where: activeAgentsWhere,
    attributes: ["Id", "FirstName", "LastName", "Email", "Phone", "role"],
    order: [["FirstName", "ASC"]],
  });
  return agents.map((agent) => ({ Id: agent.Id, name: displayName(agent), role: agent.role }));
};

// agentId null/"" clears the assignment.
const assignToAgent = async (ids, agentId, actor) => {
  const cardIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!cardIds.length) throw new ApiError(400, "Scratch card IDs are required");

  let assignment = { assignedAgentId: null, assignedAgentName: null, assignedById: null, assignedAt: null };
  if (agentId) {
    const agent = await db.user.findOne({ where: { [Op.and]: [{ Id: Number(agentId) }, activeAgentsWhere] } });
    if (!agent) throw new ApiError(404, "Active agent not found");
    assignment = {
      assignedAgentId: agent.Id,
      assignedAgentName: displayName(agent),
      assignedById: actor?.Id || null,
      assignedAt: new Date(),
    };
  }
  // Assigning also brings along the phone's other unassigned cards (first or repeat).
  // A card another agent already has stays with them; removing an assignment
  // touches only the selected cards.
  const where = { Id: { [Op.in]: cardIds } };
  if (agentId) {
    const selected = await ScratchCard().findAll({ where, attributes: ["phone"], raw: true });
    const phones = [...new Set(selected.map((card) => card.phone))];
    where[Op.or] = [{ Id: where.Id }, { phone: { [Op.in]: phones }, assignedAgentId: null }];
    delete where.Id;
  }
  const [updated] = await ScratchCard().update(assignment, { where });
  return { updated, ...assignment };
};

// Only a card sent to a courier has a sticker to print.
const markStickersPrinted = async (ids) => {
  const cardIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!cardIds.length) throw new ApiError(400, "Scratch card IDs are required");
  const stickerPrintedAt = new Date();
  const [updated] = await ScratchCard().update(
    { stickerPrintedAt },
    { where: { Id: { [Op.in]: cardIds }, courier: { [Op.ne]: null } } }
  );
  return { updated, stickerPrintedAt };
};

// The courier status filter: "none" = not sent yet, "sent" = with any courier,
// "undelivered" = sent but not delivered yet, "courier:<name>" = sent to that courier, "stage:<stage>" = see STAGE_STATUSES, "status:<status>" = one exact status,
// "courierStatus:<name>:<status>" and "courierStage:<name>:<stage>" = the same, on that courier's cards only.
const COURIERS = ["Steadfast", "Pathao"];
const STAGE_STATUSES = {
  in_courier: ["In Courier"],
  on_hold: ["On Hold", "Hold"],
  delivered: ["Delivered"],
  returned: ["Returned", "Return"],
  cancelled: ["Cancelled", "Cancel"],
};

const courierStatusCondition = async (value) => {
  const [kind, ...rest] = String(value || "").split(":");
  const arg = rest.join(":");
  if (kind === "none") return { courier: null };
  if (kind === "sent") return { courier: { [Op.ne]: null } };
  if (kind === "undelivered") return { courier: { [Op.ne]: null }, status: { [Op.notIn]: STAGE_STATUSES.delivered } };
  if (kind === "courier" && arg) return { courier: arg };
  if (kind === "status" && arg) return {
    courier: { [Op.ne]: null },
    [Op.or]: [{ status: arg }, { courierStatus: arg }],
  };
  if (kind === "courierStatus") {
    const [name, ...status] = arg.split(":");
    const exact = status.join(":");
    if (!COURIERS.includes(name) || !exact) throw new ApiError(400, "Invalid courier status filter");
    return { courier: name, [Op.or]: [{ status: exact }, { courierStatus: exact }] };
  }
  if (kind === "courierStage" && !COURIERS.includes(arg.split(":")[0])) {
    throw new ApiError(400, "Invalid courier status filter");
  }
  if ((kind === "stage" || kind === "courierStage") && arg) {
    const [name, stage] = kind === "stage" ? [null, arg] : [arg.split(":")[0], arg.split(":").slice(1).join(":")];
    if (!stage) throw new ApiError(400, "Invalid courier status filter");
    // A stage means exactly that status (plus the courier's own spelling of it, e.g.
    // Steadfast's "Hold"), not every status the stage groups: "In Courier" leaves out
    // In Review and Delivered Approval Pending, "Cancelled" leaves out Cancelled
    // Approval Pending, and so on. Those are picked one by one from the status list.
    const statuses = STAGE_STATUSES[stage];
    if (!statuses) throw new ApiError(400, "Invalid courier status filter");
    return { courier: name || { [Op.ne]: null }, status: { [Op.in]: statuses } };
  }
  throw new ApiError(400, "Invalid courier status filter");
};

// Mirrors effectiveArea in SQL: an admin's choice wins, otherwise Dhaka in the address.
const deliveryAreaCondition = (area) => {
  const mentionsDhaka = {
    [Op.or]: [
      db.sequelize.where(db.sequelize.fn("LOWER", db.sequelize.col("address")), { [Op.like]: "%dhaka%" }),
      { address: { [Op.like]: "%ঢাকা%" } },
    ],
  };
  return {
    [Op.or]: [
      { deliveryArea: area },
      {
        [Op.and]: [
          { [Op.or]: [{ deliveryArea: null }, { deliveryArea: { [Op.notIn]: DELIVERY_AREAS } }] },
          area === "inside" ? mentionsDhaka : { [Op.not]: mentionsDhaka },
        ],
      },
    ],
  };
};

const getAllFromDB = async (filters, options, user) => {
  const { page } = paginationHelpers.calculatePagination(options);
  const limit = Math.min(Math.max(Math.floor(Number(options?.limit)) || 10, 1), MAX_PAGE_SIZE);
  const skip = (page - 1) * limit;
  const { searchTerm, status, claimType } = filters || {};
  const reference = normalizeReferenceCode(filters?.reference);
  const phone = String(filters?.phone || "").trim();
  const prize = String(filters?.prize || "").trim();
  const andConditions = [];
  // Tag: "combo_prize" finds cards with more than one prize; "any"/"none" split
  // claims with and without cross products.
  if (filters?.productTag === "combo_prize") {
    andConditions.push(db.sequelize.where(
      db.sequelize.fn("COALESCE", db.sequelize.fn("JSON_LENGTH", db.sequelize.col("extraPrizes")), 0),
      { [Op.gt]: 0 },
    ));
  } else if (filters?.productTag === "any" || filters?.productTag === "none") {
    andConditions.push(db.sequelize.where(
      db.sequelize.fn("COALESCE", db.sequelize.fn("JSON_LENGTH", db.sequelize.col("crossProducts")), 0),
      filters.productTag === "any" ? { [Op.gt]: 0 } : 0,
    ));
  } else if (filters?.productTag) {
    throw new ApiError(400, "Invalid product tag filter");
  }
  // Finds the cards with one cross product.
  if (filters?.crossProductId !== undefined && filters.crossProductId !== "") {
    const id = Number(filters.crossProductId);
    if (!/^\d+$/.test(String(filters.crossProductId)) || !Number.isSafeInteger(id) || id <= 0) {
      throw new ApiError(400, "Invalid cross product filter");
    }
    andConditions.push(db.sequelize.where(
      db.sequelize.fn("JSON_CONTAINS", db.sequelize.col("crossProducts"), JSON.stringify({ Id: id })),
      1,
    ));
  }
  // "printed" = the courier sticker was printed; "not_printed" = sent to a
  // courier but its sticker not printed yet (an unsent card has no sticker).
  if (filters?.printStatus === "printed") andConditions.push({ stickerPrintedAt: { [Op.ne]: null } });
  else if (filters?.printStatus === "not_printed") andConditions.push({ stickerPrintedAt: null, courier: { [Op.ne]: null } });
  else if (filters?.printStatus) throw new ApiError(400, "Invalid print status filter");
  if (filters?.deliveryArea) {
    if (!DELIVERY_AREAS.includes(filters.deliveryArea)) throw new ApiError(400, "Invalid delivery area filter");
    andConditions.push(deliveryAreaCondition(filters.deliveryArea));
  }
  // An agent sees every card, their own assigned ones first (see `order`);
  // they can only change their own (updateOneFromDB).
  if (filters?.assignedAgentId === "unassigned") {
    andConditions.push({ assignedAgentId: null });
  } else if (filters?.assignedAgentId) {
    andConditions.push({ assignedAgentId: Number(filters.assignedAgentId) });
  }
  // A reference code finds that one claim; a phone finds every claim from it.
  // Both stay within the page's claim type, so first and repeat cards never mix.
  if (reference) andConditions.push({ referenceCode: reference });
  // "ids" (comma-separated) loads a known set of cards, e.g. the ones just sent to a courier.
  if (filters?.ids) {
    const ids = [...new Set(String(filters.ids).split(",").map((id) => id.trim()).filter(Boolean))];
    if (ids.length > 500 || ids.some((id) => !/^\d+$/.test(id))) throw new ApiError(400, "Invalid ids filter");
    andConditions.push({ Id: { [Op.in]: ids.map(Number) } });
  }
  if (phone) andConditions.push({ phone });
  if (searchTerm) {
    andConditions.push({
      [Op.or]: [
        { fullName: { [Op.like]: `%${searchTerm}%` } },
        { phone:    { [Op.like]: `%${searchTerm}%` } },
        { referenceCode: { [Op.like]: `%${searchTerm}%` } },
        { prize:    { [Op.like]: `%${searchTerm}%` } },
        db.sequelize.where(db.sequelize.cast(db.sequelize.col("extraPrizes"), "CHAR"), { [Op.like]: `%${searchTerm}%` }),
      ],
    });
  }
  // Status is the manual one and courier status its own filter, so a card must match both.
  // A sent card's status column holds the courier's status, but only Approved cards can
  // be sent, so Approved includes them and the other manual statuses never do.
  if (status) {
    andConditions.push(status === "Approved"
      ? { [Op.or]: [{ status }, { courier: { [Op.ne]: null } }] }
      : { status, courier: null });
  }
  if (filters?.courierStatus) {
    let selected = filters.courierStatus;
    if (typeof selected === "string" && selected.trim().startsWith("[")) {
      try { selected = JSON.parse(selected); } catch { throw new ApiError(400, "Invalid courier status filter"); }
    }
    if (!Array.isArray(selected)) selected = [selected];
    if (selected.length > 100 || selected.some((value) => typeof value !== "string" || !value.trim())) {
      throw new ApiError(400, "Invalid courier status filter");
    }
    if (selected.length) {
      andConditions.push({ [Op.or]: await Promise.all([...new Set(selected)].map(courierStatusCondition)) });
    }
  }
  // Claims made before the wall watch was renamed still say "Big Size Wall Watch".
  if (prize) {
    andConditions.push({
      [Op.or]: [
        { prize: prize === "Luxury Wall Watch" ? [prize, "Big Size Wall Watch"] : prize },
        db.sequelize.where(db.sequelize.fn("JSON_CONTAINS", db.sequelize.col("extraPrizes"), JSON.stringify(prize)), 1),
      ],
    });
  }
  if (claimType) {
    if (!SCRATCH_CARD_CLAIM_TYPES.includes(claimType)) throw new ApiError(400, "Invalid claim type");
    andConditions.push({ claimType });
  }
  const submitted = dayRange("createdAt", filters?.submittedFrom, filters?.submittedTo);
  if (submitted) andConditions.push(submitted);
  const approved = dayRange("approvedAt", filters?.approvedFrom, filters?.approvedTo);
  if (approved) andConditions.push(approved);
  const sent = dayRange("courierSentAt", filters?.sentFrom, filters?.sentTo);
  if (sent) andConditions.push(sent);
  const where = andConditions.length ? { [Op.and]: andConditions } : {};
  const agentId = isAgent(user) ? Number(user.Id) : null;
  const order = [
    ...(agentId ? [[db.sequelize.literal(`CASE WHEN assignedAgentId = ${agentId} THEN 0 ELSE 1 END`), "ASC"]] : []),
    ["createdAt", "DESC"],
  ];
  const [data, count, statusRows, courierStatusRows, deliveryCharges] = await Promise.all([
    ScratchCard().findAll({ where, offset: skip, limit, order }),
    ScratchCard().count({ where }),
    ScratchCard().findAll({ attributes: ["status"], where: { courier: null }, group: ["status"], raw: true }),
    // Courier statuses vary, so the courier status filter offers whatever is in use.
    ScratchCard().findAll({ attributes: ["courier", "status", "courierStatus"], where: { courier: { [Op.ne]: null } }, group: ["courier", "status", "courierStatus"], raw: true }),
    getDeliveryCharges(),
  ]);
  const statuses = [...new Set([...SCRATCH_CARD_STATUSES, ...statusRows.map((r) => r.status).filter(Boolean)])];
  // The repeat page and the combined list show what each phone claimed before.
  const rows = claimType === "first" ? data : await attachPreviousClaims(data);
  return {
    meta: {
      count, page, limit, statuses, deliveryCharges,
      courierStatuses: [...new Set(courierStatusRows.flatMap((r) => [r.status, r.courierStatus])
        .filter((value) => typeof value === "string" && value.trim()))].sort(),
      // Each courier names its statuses differently, so the filter lists them per courier
      // by the status the card shows.
      courierStatusesByCourier: Object.fromEntries(COURIERS.map((name) => [name,
        [...new Set(courierStatusRows.filter((r) => r.courier === name).map((r) => r.status)
          .filter((value) => typeof value === "string" && value.trim()))].sort()])),
    },
    // The delivery charge the courier will collect; a sent card shows what was actually sent.
    data: await withCrossProductPrices(rows.map((row) => {
      const plain = typeof row.get === "function" ? row.get({ plain: true }) : row;
      return {
        ...plain,
        prizes: prizeNames(plain),
        crossProducts: normalizeCrossProducts(plain.crossProducts),
        deliveryArea: effectiveArea(plain),
        deliveryCharge: chargeFor(plain, deliveryCharges),
      };
    })),
  };
};

// The sidebar's counts. A sent card counts under In Courier until it is delivered,
// then under Delivered, never under Approved, so Approved is the cards still to send.
const getStatusCounts = async () => {
  const [rows, sent, delivered] = await Promise.all([
    ScratchCard().findAll({
      attributes: ["status", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "count"]],
      where: { courier: null }, group: ["status"], raw: true,
    }),
    ScratchCard().count({ where: { courier: { [Op.ne]: null } } }),
    ScratchCard().count({ where: { courier: { [Op.ne]: null }, status: { [Op.in]: STAGE_STATUSES.delivered } } }),
  ]);
  const counts = Object.fromEntries(SCRATCH_CARD_STATUSES.map((status) => [status, 0]));
  rows.forEach((row) => { counts[row.status] = Number(row.count); });
  counts["In Courier"] = sent - delivered;
  counts.Delivered = delivered;
  counts.all = rows.reduce((total, row) => total + Number(row.count), sent);
  return counts;
};

const updateOneFromDB = async (id, payload, user) => {
  const row = await ScratchCard().findOne({ where: { Id: id } });
  if (!row) throw new ApiError(404, "Scratch card not found");
  // An AgentPro edits any card, assigned to them or not.
  if (isAgent(user) && !isAgentPro(user) && Number(row.assignedAgentId) !== Number(user.Id)) {
    throw new ApiError(404, "Scratch card not found");
  }
  // An Approved card is final; a sent card was Approved before it went.
  if ((row.status === "Approved" || row.courier) && normalizedRole(user) !== "superadmin") {
    throw new ApiError(403, "An approved scratch card can only be edited by a SuperAdmin");
  }
  // The parcel is booked with these, so not even a SuperAdmin changes them once sent;
  // unlinking the courier opens them again.
  if (row.courier && [payload?.prizes, payload?.prize, payload?.crossProductIds].some((value) => value !== undefined)) {
    throw new ApiError(400, `This card is already with ${row.courier}; its prize and cross products cannot change`);
  }
  const { status, note } = payload || {};
  if (status !== undefined && !SCRATCH_CARD_STATUSES.includes(status)) {
    throw new ApiError(400, "Invalid status");
  }
  if (status !== undefined && row.courier) {
    throw new ApiError(400, `This card is with ${row.courier}; its status comes from the courier`);
  }
  const changes = { ...(status !== undefined && { status }), ...(note !== undefined && { note }) };
  if (payload?.crossProductIds !== undefined) {
    const ids = payload.crossProductIds;
    if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new ApiError(400, "Cross products must be an array of valid product IDs");
    }
    const uniqueIds = [...new Set(ids)];
    const products = uniqueIds.length ? await db.product.findAll({
      where: { Id: { [Op.in]: uniqueIds } }, attributes: ["Id", "name"],
    }) : [];
    if (products.length !== uniqueIds.length) {
      throw new ApiError(400, "One or more selected products no longer exist");
    }
    const byId = new Map(products.map((product) => [product.Id, product.name]));
    changes.crossProducts = uniqueIds.map((Id) => ({ Id, name: byId.get(Id) }));
  }
  // Staff can correct claim details; agents are restricted to their assigned cards above
  // (an AgentPro edits every card).
  // "prizes" replaces the card's whole list; a single "prize" replaces it with that one.
  if (payload?.prizes !== undefined || payload?.prize !== undefined) {
    const list = payload.prizes !== undefined ? payload.prizes : [payload.prize];
    if (!Array.isArray(list) || list.length > 20) throw new ApiError(400, "Invalid prizes");
    // The same prize may repeat: a card can win two of one item.
    const names = list.map((name) => String(name ?? "").trim());
    if (!names.length || names.includes("")) throw new ApiError(400, "Prize is required");
    if (names.some((name) => name.length > 64)) throw new ApiError(400, "Prize name is too long");
    changes.prize = names[0];
    changes.extraPrizes = names.length > 1 ? names.slice(1) : null;
  }
  // The courier delivers to this address, so it is fixed once the card is sent.
  if (payload?.address !== undefined) {
    if (row.courier) throw new ApiError(400, `This card is already with ${row.courier}`);
    const address = String(payload.address).trim();
    if (!address) throw new ApiError(400, "Address is required");
    changes.address = address;
  }
  // Inside/outside Dhaka decides the delivery charge collected by the courier;
  // picking an area drops any custom charge so the area's charge applies.
  if (payload?.deliveryArea !== undefined) {
    if (!DELIVERY_AREAS.includes(payload.deliveryArea)) throw new ApiError(400, "Invalid delivery area");
    if (row.courier) throw new ApiError(400, `This card is already with ${row.courier}`);
    changes.deliveryArea = payload.deliveryArea;
    changes.codAmount = null;
  }
  // A custom delivery charge for this card; null goes back to the area's charge.
  if (payload?.deliveryCharge !== undefined) {
    if (row.courier) throw new ApiError(400, `This card is already with ${row.courier}`);
    if (payload.deliveryCharge === null || payload.deliveryCharge === "") {
      changes.codAmount = null;
    } else {
      const amount = Number(payload.deliveryCharge);
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000) throw new ApiError(400, "Invalid delivery charge");
      changes.codAmount = Math.round(amount * 100) / 100;
    }
  }
  // Moving away from Approved withdraws the approval.
  if (status === "Approved") {
    if (!row.approvedAt) changes.approvedAt = new Date();
  } else if (status !== undefined) {
    changes.approvedAt = null;
  }
  await row.update(changes);
  const plain = row.get({ plain: true });
  // The list shows these two derived fields; keep the row the admin page merges in complete.
  return (await withCrossProductPrices([{
    ...plain,
    prizes: prizeNames(plain),
    crossProducts: normalizeCrossProducts(plain.crossProducts),
    deliveryArea: effectiveArea(plain),
    deliveryCharge: chargeFor(plain, await getDeliveryCharges()),
  }]))[0];
};

const deleteIdFromDB = async (id) => {
  const row = await ScratchCard().findOne({ where: { Id: id } });
  if (!row) throw new ApiError(404, "Scratch card not found");
  await row.destroy();
  return { deleted: true };
};

module.exports = {
  isCustomer,
  checkPhone, trackByPhone, submit, createByStaff, getAllFromDB,
  getStatusCounts, updateOneFromDB, deleteIdFromDB, getAgents, assignToAgent, markStickersPrinted,
};
