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
 * Digylog's own list (`GET /statuses`). The labels ending in "*" look like the
 * driver's report before Digylog confirms it, so they never settle an order.
 * Labels with no equivalent here (address, city or customer problems) are left
 * out and read as UNKNOWN; the merchant still sees the original label.
 */
const DIGYLOG: Array<[number, string, S]> = [
  [0, 'Non envoyée', S.PENDING],
  [1, 'En cours de réception au hub de livraison', S.IN_TRANSIT],
  [2, 'Reçu', S.AT_WAREHOUSE],
  [3, 'En cours de livraison', S.OUT_FOR_DELIVERY],
  [4, 'Injoignable', S.UNREACHABLE],
  [5, 'Reportée', S.POSTPONED],
  [6, 'Livrée', S.DELIVERED],
  [7, 'Annulée', S.CANCELLED],
  [8, 'Retournée', S.RETURNED_TO_SELLER],
  [9, 'Refusée', S.REFUSED],
  [10, 'En cours de réception au hub de retour', S.RETURN_IN_TRANSIT],
  [11, 'Au hub de retour', S.RETURN_IN_TRANSIT],
  [13, 'Supprimée', S.CANCELLED],
  [14, 'En cours de dispatch', S.AT_WAREHOUSE],
  [15, 'Récupérée', S.PICKED_UP],
  [16, 'En cours de réception au network', S.IN_TRANSIT],
  [17, 'Au hub network', S.AT_WAREHOUSE],
  [18, 'Programmée', S.POSTPONED],
  [19, "En cours d'expédition", S.IN_TRANSIT],
  [20, 'En cours de Confirmation', S.PENDING],
  [21, 'Injoignable 1er tentative (CA)', S.UNREACHABLE],
  [22, 'Injoignable 2éme tentative (CA)', S.UNREACHABLE],
  [23, 'Reporter par ca', S.POSTPONED],
  [25, 'Annulée par ca', S.CANCELLED],
  [26, 'Confirmée', S.CONFIRMED],
  [30, "En cours d'expédition au hub de retour", S.RETURN_IN_TRANSIT],
  [31, "En cours d'expédition au network", S.IN_TRANSIT],
  [32, 'En cours de transfert de hub de retour', S.RETURN_IN_TRANSIT],
  [37, 'Réceptionnée par le ramasseur', S.PICKED_UP],
  [38, "Blocage d'envoi", S.PENDING],
  [39, "En cours d'expédition depuis FC", S.IN_TRANSIT],
  [40, 'Retour en préparation', S.RETURN_PENDING],
  [41, 'En cours de retour au FC', S.RETURN_IN_TRANSIT],
  [42, 'En cours de retour au FC', S.RETURN_IN_TRANSIT],
  [43, 'Injoignable *', S.UNREACHABLE],
  [44, 'Reportée *', S.POSTPONED],
  [45, 'Livrée *', S.OUT_FOR_DELIVERY],
  [46, 'Annulée *', S.OUT_FOR_DELIVERY],
  [47, 'Refusée *', S.OUT_FOR_DELIVERY],
  [49, 'En cours de préparation en FC', S.PENDING],
  [50, 'En cours de réception au network - BTN', S.IN_TRANSIT],
  [51, 'Non Reçu', S.PENDING],
  [52, 'Annulée par FC', S.CANCELLED],
  [53, 'En cours de transfert de hub de livraison', S.IN_TRANSIT],
  [54, 'En cours de réception au hub - BTH', S.IN_TRANSIT],
  [64, 'Numéro incorrect', S.UNREACHABLE],
  [65, 'Numéro incorrect *', S.UNREACHABLE],
  [72, 'Rappel en cours *', S.UNREACHABLE],
  [73, 'Confirmé par livreur *', S.OUT_FOR_DELIVERY],
  [76, 'En cours de réception au network - BEFC', S.IN_TRANSIT],
  [77, 'En cours de dispatch (Circuit)', S.AT_WAREHOUSE],
  [78, 'En cours de retour au vendeur (Ramassage)', S.RETURN_IN_TRANSIT],
  [79, 'Retour en agence - Attente vendeur', S.RETURN_IN_TRANSIT],
  [81, 'Retour récupéré par le ramasseur', S.RETURN_IN_TRANSIT],
];
const DIGYLOG_BY_ID = new Map(DIGYLOG.map(([id, , status]) => [id, status]));
const DIGYLOG_BY_LABEL = new Map(
  DIGYLOG.map(([, label, status]) => [digylogKey(label), status]),
);

/** Matches the whole label; "Livré" and "Livrée" are the same, "Livrée *" is not. */
export function normalizeDigylogStatus(value: string | null | undefined): S {
  const label = value?.trim() ?? '';
  return (
    (/^\d+$/.test(label)
      ? DIGYLOG_BY_ID.get(Number(label))
      : DIGYLOG_BY_LABEL.get(digylogKey(label))) ?? S.UNKNOWN
  );
}

function digylogKey(label: string): string {
  const key = statusKey(label).replace(/EE(?=_|$)/g, 'E');
  return label.trim().endsWith('*') ? `${key}*` : key;
}
