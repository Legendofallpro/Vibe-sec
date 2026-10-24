export class ParcelRejected extends Error {
  constructor(message) {
    super(message);
    this.name = "ParcelRejected";
  }
}

export const MAX_WEIGHT_KG = 20;

/** Quotes the shipping price in cents for a parcel weight in kilograms. */
export function quote(weightKg) {
  if (!(weightKg > 0)) {
    throw new ParcelRejected("Parcel weight must be positive.");
  }
  if (weightKg > MAX_WEIGHT_KG) {
    throw new ParcelRejected(`Parcels over ${MAX_WEIGHT_KG} kg are not accepted.`);
  }
  return 500 + Math.ceil(weightKg) * 120;
}
