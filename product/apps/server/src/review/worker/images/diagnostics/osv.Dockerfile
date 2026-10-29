# OSV-Scanner. Scans run with --offline and a mounted database.
# Refresh downloads the database in a separate step. This image does not.
FROM ghcr.io/google/osv-scanner:v2.7.0@sha256:4f3b7e2c64b9d38a5febc5a7e4a3dfef1d1362f726dea7a2ef4762b46469fcd0

COPY NOTICE /opt/vibe-sec/NOTICE
