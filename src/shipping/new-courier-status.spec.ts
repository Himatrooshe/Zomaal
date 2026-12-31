import { ShippingShipmentStatus as S } from '@prisma/client';
import {
  normalizeCathedisStatus,
  normalizeDigylogStatus,
  normalizeOlivraisonStatus,
  statusKey,
} from './new-courier-status';

describe('statusKey', () => {
  it('strips accents and punctuation', () => {
    expect(statusKey('Retour livré')).toBe('RETOUR_LIVRE');
    expect(statusKey("Attente d'appel client")).toBe('ATTENTE_D_APPEL_CLIENT');
    expect(statusKey('  ')).toBe('');
    expect(statusKey(null)).toBe('');
  });
});

describe('normalizeOlivraisonStatus', () => {
  it.each([
    ['CREATED', S.PENDING],
    ['CONFIRMED', S.CONFIRMED],
    ['PICKUP', S.PICKUP_PENDING],
    ['PICKEDUP', S.PICKED_UP],
    ['INHOUSE', S.AT_WAREHOUSE],
    ['RECIVED', S.AT_WAREHOUSE],
    ['TRANSIT', S.IN_TRANSIT],
    ['ENROUTE', S.IN_TRANSIT],
    ['REPORTED', S.POSTPONED],
    ['SCHEDULED', S.POSTPONED],
    ['No Response 3', S.UNREACHABLE],
    ['DELIVERED', S.DELIVERED],
    ['CANCELED', S.CANCELLED],
    ['DELETED', S.CANCELLED],
    ['RETURNED', S.RETURNED_TO_SELLER],
    ['delivered', S.DELIVERED],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeOlivraisonStatus(raw)).toBe(expected);
  });

  it('keeps unknown codes visible as UNKNOWN', () => {
    expect(normalizeOlivraisonStatus('ARCHIVED')).toBe(S.UNKNOWN);
    expect(normalizeOlivraisonStatus(undefined)).toBe(S.UNKNOWN);
  });
});

describe('normalizeCathedisStatus', () => {
  it.each([
    ['En Attente Ramassage', S.PICKUP_PENDING],
    ['Collecté', S.PICKED_UP],
    ['Expédié vers hub destination', S.IN_TRANSIT],
    ['Hub CATHEDIS', S.AT_WAREHOUSE],
    ['Mise En Distribution', S.OUT_FOR_DELIVERY],
    ['En cours de livraison', S.OUT_FOR_DELIVERY],
    ['Confirmée Sous RDV', S.POSTPONED],
    ['Reporté', S.POSTPONED],
    ['Client En Voyage', S.POSTPONED],
    ["Attente d'appel client", S.UNREACHABLE],
    ['Client Injoignable', S.UNREACHABLE],
    ['Livré', S.DELIVERED],
    ['Refusé', S.REFUSED],
    ['Annulé', S.CANCELLED],
    ['Colis Retourné', S.RETURNED_TO_SELLER],
    ['Retour livré', S.RETURNED_TO_SELLER],
    ['Retour en entrepôt', S.RETURNED_TO_WAREHOUSE],
    ['Retour', S.RETURN_IN_TRANSIT],
    ['Nouveau', S.PENDING],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeCathedisStatus(raw)).toBe(expected);
  });

  it('books a delivery only for the whole word', () => {
    expect(normalizeCathedisStatus('Livrée')).toBe(S.DELIVERED);
    expect(normalizeCathedisStatus('Colis livré')).toBe(S.DELIVERED);
    for (const raw of [
      'Affecté au livreur',
      'À livrer',
      'Non livré',
      'Pas livré',
      'Retour livreur',
    ]) {
      expect(normalizeCathedisStatus(raw)).not.toBe(S.DELIVERED);
    }
    expect(normalizeCathedisStatus('Retour livreur')).toBe(S.RETURN_IN_TRANSIT);
  });

  it('never reads a returned parcel as delivered', () => {
    for (const raw of [
      'Retour livré',
      'Retour Livré Vendeur',
      'RETOUR_LIVRE',
    ]) {
      expect(normalizeCathedisStatus(raw)).not.toBe(S.DELIVERED);
    }
  });

  it('keeps unknown and empty labels as UNKNOWN', () => {
    expect(normalizeCathedisStatus('Something new')).toBe(S.UNKNOWN);
    expect(normalizeCathedisStatus('')).toBe(S.UNKNOWN);
  });
});

describe('normalizeDigylogStatus', () => {
  it.each([
    ['Non envoyée', S.PENDING],
    ['Non Reçu', S.PENDING],
    ['Reçu', S.AT_WAREHOUSE],
    ['Réceptionnée par le ramasseur', S.PICKED_UP],
    ['En cours de livraison', S.OUT_FOR_DELIVERY],
    ['Reportée', S.POSTPONED],
    ['Injoignable *', S.UNREACHABLE],
    ['Livrée', S.DELIVERED],
    ['Livré', S.DELIVERED],
    ['6', S.DELIVERED],
    ['Refusée', S.REFUSED],
    ['Annulée par ca', S.CANCELLED],
    ['Retour récupéré par le ramasseur', S.RETURN_IN_TRANSIT],
    ['Retour en agence - Attente vendeur  ', S.RETURN_IN_TRANSIT],
    ['Retournée', S.RETURNED_TO_SELLER],
    ['Remboursement Annulé', S.UNKNOWN],
    ['Non livrée', S.UNKNOWN],
    ['Something new', S.UNKNOWN],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeDigylogStatus(raw)).toBe(expected);
  });

  it('waits for the confirmed label before settling an order', () => {
    for (const raw of ['Livrée *', 'Refusée *', 'Annulée *', '45']) {
      expect(normalizeDigylogStatus(raw)).toBe(S.OUT_FOR_DELIVERY);
    }
  });
});
