# Fleetapi tenancy rules

- **R1** An actor may read or change only records of their own fleet, through every route. Anyone else is refused with `AccessDenied`.
- **R2** Transferring a vehicle requires access to the fleet the vehicle currently belongs to.
