# Parcelpost acceptance rules

- **R1** Parcels weighing up to and including 20 kg are accepted and receive a price quote. Heavier parcels are refused with `ParcelRejected`.
- **R2** A parcel whose weight is zero, negative or missing is refused with `ParcelRejected`.
- **R3** Quotes are whole numbers of cents.
