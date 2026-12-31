import { ShippingShipmentStatus as S } from '@prisma/client';

/** "Retour livré" -> "RETOUR_LIVRE", "Client Injoignable CRC" -> "CLIENT_INJOIGNABLE_CRC". */
export function statusKey(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const OLIVRAISON: Record<string, S> = {
  NEW: S.PENDING,
  CREATED: S.PENDING,
  CONFIRMED: S.CONFIRMED,
  PICKUP: S.PICKUP_PENDING,
  PICKEDUP: S.PICKED_UP,
  PICKED_UP: S.PICKED_UP,
  INHOUSE: S.AT_WAREHOUSE,
  RECIVED: S.AT_WAREHOUSE,
  RECEIVED: S.AT_WAREHOUSE,
  TRANSIT: S.IN_TRANSIT,
  IN_TRANSIT: S.IN_TRANSIT,
  ENROUTE: S.IN_TRANSIT,
  ON_A_TRIP: S.IN_TRANSIT,
  OUT_FOR_DELIVERY: S.OUT_FOR_DELIVERY,
  REPORTED: S.POSTPONED,
  SCHEDULED: S.POSTPONED,
  POSTPONED: S.POSTPONED,
  RELANCED: S.POSTPONED,
  PRICE_PROBLEM: S.POSTPONED,
  CLIENT_ABSENT: S.UNREACHABLE,
  UNREACHABLE: S.UNREACHABLE,
  INCORRECT_PHONE: S.UNREACHABLE,
  NO_RESPONSE_1: S.UNREACHABLE,
  NO_RESPONSE_2: S.UNREACHABLE,
  NO_RESPONSE_3: S.UNREACHABLE,
  NO_RESPONSE_4: S.UNREACHABLE,
  DELIVERED: S.DELIVERED,
  CANCELED: S.CANCELLED,
  CANCELLED: S.CANCELLED,
  DELETED: S.CANCELLED,
  REFUSED: S.REFUSED,
  NOT_SERIOUS: S.REFUSED,
  RETURNED: S.RETURNED_TO_SELLER,
};

/** Olivraison package status codes (CREATED, PICKEDUP, DELIVERED…). */
export function normalizeOlivraisonStatus(value: string | null | undefined): S {
  return OLIVRAISON[statusKey(value)] ?? S.UNKNOWN;
}

/**
 * Cathedis names its delivery statuses in French ("En Attente Ramassage",
 * "Livré", "Retour"…) and they vary by account, so match on keywords. Order
 * matters: "Retour livré" is a return, not a delivery. DELIVERED books revenue,
 * so only the whole word counts: not "livreur", "à livrer" or "non livré".
 */
const CATHEDIS_RULES: Array<[RegExp, S]> = [
  [/ANNUL|CANCEL/, S.CANCELLED],
  [/REFUS/, S.REFUSED],
  [
    /RETOURNE|RETOUR.*(LIVREE?(_|$)|RECU|VENDEUR|EXPEDITEUR)|RETURNED/,
    S.RETURNED_TO_SELLER,
  ],
  [/RETOUR.*(ENTREPOT|HUB|AGENCE)/, S.RETURNED_TO_WAREHOUSE],
  [/RETOUR|RETURN/, S.RETURN_IN_TRANSIT],
  [
    /INJOIGN|PAS_DE_REPONSE|ABSENT|UNREACHABLE|NUMERO_ERRONE|TELEPHONE|ATTENTE_D_APPEL/,
    S.UNREACHABLE,
  ],
  [/REPORT|PROGRAMM|POSTPON|RDV|VOYAGE/, S.POSTPONED],
  [
    /EN_COURS_DE_LIVRAISON|DISTRIBU|OUT_FOR_DELIVERY|EN_LIVRAISON/,
    S.OUT_FOR_DELIVERY,
  ],
  [/^(?!NON_|NOT_|PAS_)(.*_)?(LIVREE?|DELIVERED)(_|$)/, S.DELIVERED],
  [/EXPEDI|TRANSIT|SHIPPED/, S.IN_TRANSIT],
  [/ATTENTE.*RAMASS|PICKUP/, S.PICKUP_PENDING],
  [/RAMASS|COLLECT/, S.PICKED_UP],
  [/PREPARATION|HUB|ENTREPOT|RECU/, S.AT_WAREHOUSE],
  [/CONFIRM/, S.CONFIRMED],
  [/NOUVEAU|CREE|BROUILLON|EN_ATTENTE|PENDING/, S.PENDING],
];

export function normalizeCathedisStatus(value: string | null | undefined): S {
  const key = statusKey(value);
  if (!key) return S.UNKNOWN;
  return (
    CATHEDIS_RULES.find(([pattern]) => pattern.test(key))?.[1] ?? S.UNKNOWN
  );
}

/**
 * Digylog also names statuses in French ("Livrée", "Reportée"…). "Non …"
 * describes an order it has not taken yet, or something that did not happen.
 */
export function normalizeDigylogStatus(value: string | null | undefined): S {
  const key = statusKey(value);
  if (/^NON_(RECU|ENVOY|EXPEDI|RAMASS)/.test(key)) return S.PENDING;
  if (/^(NON|PAS)_(?!DE_REPONSE)/.test(key)) return S.UNKNOWN;
  return normalizeCathedisStatus(value);
}
