import React from 'react';
import { Gift } from 'lucide-react';
import '../styles/golden-offer.css';

/**
 * «Regalo»: el tratamiento que una golden offer incluye sin costo. Va junto al
 * nombre del tratamiento en cada pantalla que lo lista, para que nadie lo cobre
 * ni se extrañe de verlo en S/ 0.
 */
export const GiftBadge: React.FC<{ isGift?: boolean | null }> = ({ isGift }) =>
  isGift ? (
    <span className="gift-badge" data-testid="gift-badge" title="Regalo de una golden offer: no se cobra">
      <Gift size={12} aria-hidden="true" />
      Regalo
    </span>
  ) : null;
