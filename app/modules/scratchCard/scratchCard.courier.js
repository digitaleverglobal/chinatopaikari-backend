const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const { courierClient: courier } = require("../order/order.service");
const { getDeliveryCharges, chargeFor } = require("./scratchCard.delivery");
const { withCrossProductPrices, collectionTotal } = require("./scratchCard.pricing");
const { prizeNames } = require("./scratchCard.prizes");

const ScratchCard = () => db.scratchCard;

// Once a card is with the courier its status is the courier's own status,
// shown as-is ("in_review" -> "In Review").
const humanizeCourierStatus = (value) =>
  String(value || "")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || "In Courier";

// Groups a courier's own status into a stage the admin can filter on:
// in_courier, on_hold, delivered, returned or cancelled.
const courierStage = (provider, rawStatus) => {
  const map = provider === "Pathao" ? courier.mapPathaoStatusToOrderStatus : courier.mapSteadfastStatusToOrderStatus;
  return map(rawStatus) || "in_courier";
};

// Delivered, cancelled and returned parcels no longer change, so the sync stops checking them.
// An "..._approval_pending" status (e.g. Steadfast's cancelled_approval_pending) still
// waits for the courier to confirm, so it keeps being checked.
const isFinal = (mappedOrderStatus, rawStatus) =>
  ["delivered", "cancelled", "returned"].includes(mappedOrderStatus)
  && !/approval_pending/i.test(String(rawStatus || ""));

// A courier's "Pending" (booked, not picked up yet) would read like our own
// pre-approval Pending, so it is shown as "In Courier" instead.
const displayCourierStatus = (rawStatus) => {
  const status = humanizeCourierStatus(rawStatus);
  return status === "Pending" ? "In Courier" : status;
};

const courierFields = (provider, rawStatus, mappedOrderStatus, extra = {}) => ({
  courier: provider,
  courierStatus: String(rawStatus || "").slice(0, 64) || null,
  courierFinal: isFinal(mappedOrderStatus, rawStatus),
  status: displayCourierStatus(rawStatus).slice(0, 32),
  ...extra,
});

// The prize is free; COD includes cross products plus delivery.
const steadfastPayload = (card, codAmount) => courier.compactObject({
  invoice: card.referenceCode,
  recipient_name: String(card.fullName).slice(0, 100),
  recipient_phone: courier.normalizeCourierPhone(card.phone),
  recipient_address: String(card.address).replace(/\s+/g, " ").trim().slice(0, 250),
  cod_amount: codAmount,
  item_description: `Scratch card prize: ${prizeNames(card).join(", ")}`.slice(0, 250),
  note: `Scratch card ${card.referenceCode}. Collect total COD (${codAmount} Tk)`,
});

const pathaoPayload = (card, config, codAmount) => courier.compactObject({
  store_id: config.storeId,
  merchant_order_id: card.referenceCode,
  recipient_name: String(card.fullName).slice(0, 100),
  recipient_phone: courier.normalizeCourierPhone(card.phone),
  recipient_address: String(card.address).replace(/\s+/g, " ").trim().slice(0, 220),
  recipient_city: config.recipientCity,
  recipient_zone: config.recipientZone,
  recipient_area: config.recipientArea,
  delivery_type: config.deliveryType,
  item_type: config.itemType,
  item_quantity: 1,
  item_weight: config.itemWeight,
  item_description: `Scratch card prize: ${prizeNames(card).join(", ")}`.slice(0, 250),
  special_instruction: `Collect total COD (${codAmount} Tk)`,
  amount_to_collect: codAmount,
});

// Splits the selection into cards that can go now and the reasons the rest can't.
const loadSendable = async (ids, provider) => {
  const cardIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!cardIds.length) throw new ApiError(400, "Scratch card IDs are required");
  // 500 is Steadfast's bulk-order maximum; the admin sends in chunks of this size.
  const limit = 500;
  if (cardIds.length > limit) throw new ApiError(400, `At most ${limit} scratch cards can be sent to ${provider} at once`);

  const cards = await ScratchCard().findAll({ where: { Id: { [Op.in]: cardIds } } });
  const byId = new Map(cards.map((card) => [card.Id, card]));
  const ready = [];
  const skipped = [];
  for (const id of cardIds) {
    const card = byId.get(id);
    const ref = card?.referenceCode || id;
    if (!card) skipped.push({ reference: ref, message: "Scratch card not found" });
    else if (card.courier) skipped.push({ reference: ref, message: `Already sent to ${card.courier}` });
    else if (card.status !== "Approved") skipped.push({ reference: ref, message: `Only Approved cards can be sent (this one is ${card.status})` });
    else if (provider === "Pathao" && String(card.address).trim().length < 10) {
      skipped.push({ reference: ref, message: "Pathao needs an address of at least 10 characters" });
    } else ready.push(card);
  }
  const priced = await withCrossProductPrices(ready);
  const charges = await getDeliveryCharges();
  const sendable = ready.filter((card, index) => {
    const total = collectionTotal(priced[index], chargeFor(card, charges));
    if (total === null) {
      skipped.push({ reference: card.referenceCode, message: "Cross product price is missing or varies by variant; set one exact selling price before sending" });
      return false;
    }
    card.setDataValue("courierCodAmount", total);
    return true;
  });
  return { ready: sendable, skipped };
};

// A send whose reply never reached us (e.g. the bulk call timed out after
// Steadfast had booked the parcels) leaves the parcel booked at Steadfast
// while the card still reads Approved here; sending it again would book a
// second parcel, so the card is linked to that parcel instead. Steadfast's
// invoice lookup gives no consignment ID; the sync still finds the parcel by
// invoice. Steadfast answers 401 for an invoice it has never seen.
const LOOKUP_CONCURRENCY = 5;
const lookUpSteadfastParcels = async (cards, skipped) => {
  const fresh = [];
  const booked = [];
  for (let start = 0; start < cards.length; start += LOOKUP_CONCURRENCY) {
    await Promise.all(cards.slice(start, start + LOOKUP_CONCURRENCY).map(async (card) => {
      try {
        const response = await courier.steadfastRequest(`/status_by_invoice/${encodeURIComponent(card.referenceCode)}`);
        booked.push({ card, rawStatus: response?.delivery_status || "in_review" });
      } catch (error) {
        if (error.statusCode === 401) fresh.push(card);
        else skipped.push({ reference: card.referenceCode, message: `Could not check Steadfast for an existing parcel: ${error.message}` });
      }
    }));
  }
  return { fresh: cards.filter((card) => fresh.includes(card)), booked };
};

const wasUnlinkedFromSteadfast = (card) => String(card.note || "").includes("Unlinked from Steadfast");

const splitBookedAtSteadfast = async (cards, skipped) => {
  const { fresh, booked } = await lookUpSteadfastParcels(cards, skipped);
  // Steadfast keeps an unlinked card's parcel under the same invoice; that parcel
  // was let go on purpose, so it is not linked back.
  return {
    fresh,
    booked: booked.filter(({ card, rawStatus }) => {
      if (!wasUnlinkedFromSteadfast(card)) return true;
      skipped.push({
        reference: card.referenceCode,
        message: `Was unlinked from Steadfast but its parcel is still there (${displayCourierStatus(rawStatus)}); Steadfast does not take the same invoice twice, so update that parcel in the Steadfast panel or send this card to Pathao`,
      });
      return false;
    }),
  };
};

// A card still reading Approved may already have a Steadfast parcel we never recorded,
// and sending it to Pathao would ship the prize twice. Only an unlinked card (let go on
// purpose) or a parcel Steadfast has finally cancelled can go; if Steadfast can't be
// checked the card waits.
const withoutLiveSteadfastParcel = async (cards, skipped) => {
  const unlinked = cards.filter(wasUnlinkedFromSteadfast);
  const { fresh, booked } = await lookUpSteadfastParcels(cards.filter((card) => !unlinked.includes(card)), skipped);
  const cancelled = booked.filter(({ card, rawStatus }) => {
    const mapped = courier.mapSteadfastStatusToOrderStatus(rawStatus);
    if (mapped === "cancelled" && isFinal(mapped, rawStatus)) return true;
    skipped.push({
      reference: card.referenceCode,
      message: `Already booked at Steadfast (${displayCourierStatus(rawStatus)}) but not recorded here, so Pathao would be a second parcel. Send it to Steadfast to link that parcel, or cancel the parcel in the Steadfast panel first`,
    });
    return false;
  }).map(({ card }) => card);
  return cards.filter((card) => unlinked.includes(card) || fresh.includes(card) || cancelled.includes(card));
};

const pathaoParcelStatus = async (consignmentId) => {
  const response = await courier.pathaoRequestFirst([
    `/aladdin/api/v1/orders/${encodeURIComponent(consignmentId)}/info`,
    `/aladdin/api/v1/orders/${encodeURIComponent(consignmentId)}`,
  ]);
  const data = response?.data || response || {};
  return data.order_status_slug || data.order_status || data.status_slug || data.status || "";
};

const wasUnlinkedFromPathao = (card) => String(card.note || "").includes("Unlinked from Pathao");
const unlinkedPathaoConsignments = (card) =>
  [...String(card.note || "").matchAll(/Unlinked from Pathao \(CID ([^,\s)]+)/g)].map((match) => match[1]);

// Why a card unlinked from Pathao can't go to Pathao again, or null if it can.
const unlinkedPathaoBlock = async (card) => {
  const consignments = unlinkedPathaoConsignments(card);
  if (!consignments.length) {
    return "Was unlinked from Pathao but its old consignment ID is not recorded, so it may still be booked; check the Pathao panel";
  }
  for (const consignmentId of consignments) {
    let rawStatus;
    try {
      rawStatus = await pathaoParcelStatus(consignmentId);
    } catch (error) {
      return `Could not check Pathao for its old parcel ${consignmentId}: ${error.message}`;
    }
    const mapped = courier.mapPathaoStatusToOrderStatus(rawStatus);
    if (mapped !== "cancelled" || !isFinal(mapped, rawStatus)) {
      return `Was unlinked from Pathao but its parcel ${consignmentId} is still there (${displayCourierStatus(rawStatus)}), so sending again would be a second parcel. Cancel that parcel in the Pathao panel first`;
    }
  }
  return null;
};

// Unlinking only changes our record: the parcel stays booked at Pathao, and Pathao
// would book a second one for the same card. Only a parcel Pathao has finally
// cancelled lets the card go again; if Pathao can't be checked the card waits.
const withoutUnlinkedPathaoParcel = async (cards, skipped) => {
  const unlinked = cards.filter(wasUnlinkedFromPathao);
  const blocked = new Set();
  for (let start = 0; start < unlinked.length; start += LOOKUP_CONCURRENCY) {
    await Promise.all(unlinked.slice(start, start + LOOKUP_CONCURRENCY).map(async (card) => {
      const message = await unlinkedPathaoBlock(card);
      if (!message) return;
      blocked.add(card);
      skipped.push({ reference: card.referenceCode, message });
    }));
  }
  return cards.filter((card) => !blocked.has(card));
};

const sendToSteadfast = async (ids) => {
  const { ready: candidates, skipped } = await loadSendable(ids, "Steadfast");
  const { fresh: ready, booked } = await splitBookedAtSteadfast(candidates, skipped);
  const charges = await getDeliveryCharges();
  const sent = [];
  await Promise.all(booked.map(async ({ card, rawStatus }) => {
    await card.update(courierFields("Steadfast", rawStatus, courier.mapSteadfastStatusToOrderStatus(rawStatus), {
      courierSentAt: card.courierSentAt || new Date(),
      codAmount: chargeFor(card, charges),
      courierCodAmount: Number(card.courierCodAmount),
    }));
    sent.push({ id: card.Id, reference: card.referenceCode, trackingCode: null, linked: true });
  }));
  if (!ready.length) return { sent, skipped };

  const codAmounts = ready.map((card) => Number(card.courierCodAmount));
  const payloads = ready.map((card, index) => steadfastPayload(card, codAmounts[index]));
  const response = await courier.steadfastRequest("/create_order/bulk-order", {
    method: "POST",
    body: { data: JSON.stringify(payloads) },
    timeoutMs: courier.STEADFAST_BULK_TIMEOUT_MS,
  });
  const rowFor = courier.steadfastBulkRows(response);
  await Promise.all(ready.map(async (card, index) => {
    const row = rowFor(card.referenceCode, index);
    const ok = String(row.status || "").toLowerCase() === "success" || row.tracking_code || row.consignment_id;
    if (!ok) {
      skipped.push({ reference: card.referenceCode, message: row.message || "Steadfast rejected this card" });
      return;
    }
    const rawStatus = row.delivery_status || "in_review";
    await card.update(courierFields("Steadfast", rawStatus, courier.mapSteadfastStatusToOrderStatus(rawStatus), {
      consignmentId: row.consignment_id ? String(row.consignment_id) : null,
      trackingCode: row.tracking_code || null,
      courierSentAt: new Date(),
      codAmount: chargeFor(card, charges),
      courierCodAmount: codAmounts[index],
    }));
    sent.push({ id: card.Id, reference: card.referenceCode, trackingCode: row.tracking_code || null });
  }));
  return { sent, skipped };
};

const sendToPathao = async (ids) => {
  const { ready: candidates, skipped } = await loadSendable(ids, "Pathao");
  const relinkable = await withoutUnlinkedPathaoParcel(candidates, skipped);
  const ready = await withoutLiveSteadfastParcel(relinkable, skipped);
  if (!ready.length) return { sent: [], skipped };

  const config = await courier.getPathaoConfig();
  const token = await courier.pathaoToken(config);
  const charges = await getDeliveryCharges();
  const sent = [];
  for (const card of ready) {
    try {
      const codAmount = Number(card.courierCodAmount);
      const response = await courier.pathaoRequest("/aladdin/api/v1/orders", {
        method: "POST", body: pathaoPayload(card, config, codAmount), config, token,
      });
      const data = response?.data || response || {};
      const rawStatus = data.order_status || data.status || "Pending";
      const consignmentId = data.consignment_id || data.consignmentId || null;
      await card.update(courierFields("Pathao", rawStatus, courier.mapPathaoStatusToOrderStatus(rawStatus), {
        consignmentId: consignmentId ? String(consignmentId) : null,
        trackingCode: consignmentId ? String(consignmentId) : null,
        courierSentAt: new Date(),
        codAmount: chargeFor(card, charges),
        courierCodAmount: codAmount,
      }));
      sent.push({ id: card.Id, reference: card.referenceCode, trackingCode: consignmentId });
    } catch (error) {
      skipped.push({ reference: card.referenceCode, message: error.message || "Pathao rejected this card" });
    }
  }
  return { sent, skipped };
};

const sendToCourier = (provider, ids) => {
  if (provider === "steadfast") return sendToSteadfast(ids);
  if (provider === "pathao") return sendToPathao(ids);
  throw new ApiError(400, "Unknown courier");
};

// The background sync must not overwrite a card that changed while the
// courier was answering, so it only writes if the card is as it read it.
const saveSync = async (card, values, automatic) => {
  if (!automatic) return card.update(values);
  await ScratchCard().update(values, {
    where: { Id: card.Id, courier: card.courier, courierStatus: card.courierStatus },
  });
};

const syncSteadfastStatusInDB = async (id, { automatic = false } = {}) => {
  const card = await ScratchCard().findOne({ where: { Id: id } });
  if (!card || card.courier !== "Steadfast") throw new ApiError(404, "Scratch card is not with Steadfast");
  const path = card.consignmentId
    ? `/status_by_cid/${encodeURIComponent(card.consignmentId)}`
    : `/status_by_invoice/${encodeURIComponent(card.referenceCode)}`;
  const response = await courier.steadfastRequest(path);
  const rawStatus = response?.delivery_status || response?.status_text || "";
  if (!rawStatus) return card;
  await saveSync(card, courierFields("Steadfast", rawStatus, courier.mapSteadfastStatusToOrderStatus(rawStatus)), automatic);
  return card;
};

const syncPathaoStatusInDB = async (id, { automatic = false } = {}) => {
  const card = await ScratchCard().findOne({ where: { Id: id } });
  if (!card || card.courier !== "Pathao") throw new ApiError(404, "Scratch card is not with Pathao");
  if (!card.consignmentId) throw new ApiError(400, "Pathao consignment id is missing");
  const rawStatus = await pathaoParcelStatus(card.consignmentId);
  if (!rawStatus) return card;
  await saveSync(card, courierFields("Pathao", rawStatus, courier.mapPathaoStatusToOrderStatus(rawStatus)), automatic);
  return card;
};

// Manual "Sync status" from the admin list.
const syncSelected = async (ids) => {
  const cardIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!cardIds.length) throw new ApiError(400, "Scratch card IDs are required");
  const cards = await ScratchCard().findAll({
    where: { Id: { [Op.in]: cardIds }, courier: { [Op.in]: ["Steadfast", "Pathao"] } },
    attributes: ["Id", "referenceCode", "courier"],
  });
  const synced = [];
  const failed = [];
  for (const card of cards) {
    try {
      const sync = card.courier === "Steadfast" ? syncSteadfastStatusInDB : syncPathaoStatusInDB;
      await sync(card.Id);
      synced.push(card.referenceCode);
    } catch (error) {
      failed.push({ reference: card.referenceCode, message: error.message });
    }
  }
  return { synced, failed, notWithCourier: cardIds.length - cards.length };
};

// Unlink a card sent to the wrong courier so it can be sent again. Only our
// record changes: the parcel stays booked at the courier and has to be
// cancelled in their panel, so the old consignment is kept in the note.
const unlinkSelected = async (ids, user) => {
  const cardIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!cardIds.length) throw new ApiError(400, "Scratch card IDs are required");
  const cards = await ScratchCard().findAll({ where: { Id: { [Op.in]: cardIds } } });
  const byId = new Map(cards.map((card) => [card.Id, card]));
  const unlinked = [];
  const skipped = [];
  for (const id of cardIds) {
    const card = byId.get(id);
    const ref = card?.referenceCode || id;
    if (!card) skipped.push({ reference: ref, message: "Scratch card not found" });
    else if (!card.courier) skipped.push({ reference: ref, message: "Not sent to any courier" });
    else if (courierStage(card.courier, card.courierStatus) === "delivered") {
      skipped.push({ reference: ref, message: `Already delivered by ${card.courier}` });
    } else {
      const previous = card.courier;
      const parcel = [
        card.consignmentId && `CID ${card.consignmentId}`,
        card.trackingCode && card.trackingCode !== card.consignmentId && `Tracking ${card.trackingCode}`,
      ].filter(Boolean).join(", ") || "no consignment ID";
      const by = [user?.FirstName, user?.LastName].filter(Boolean).join(" ").trim() || user?.Email || `User ${user?.Id}`;
      const line = `[${new Date().toISOString().slice(0, 16).replace("T", " ")}] Unlinked from ${previous} (${parcel}, status ${card.status}) by ${by}`;
      await card.update({
        courier: null,
        consignmentId: null,
        trackingCode: null,
        courierStatus: null,
        courierFinal: false,
        courierSentAt: null,
        courierCodAmount: null,
        // The printed sticker was for the old parcel.
        stickerPrintedAt: null,
        // Only Approved cards can be sent, so this puts it back in the queue.
        status: "Approved",
        approvedAt: card.approvedAt || new Date(),
        note: card.note ? `${card.note}\n${line}` : line,
      });
      unlinked.push({ reference: card.referenceCode, courier: previous });
    }
  }
  return { unlinked, skipped };
};

module.exports = { courierStage, sendToCourier, syncSelected, unlinkSelected, syncSteadfastStatusInDB, syncPathaoStatusInDB };
