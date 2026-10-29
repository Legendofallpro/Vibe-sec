# Semgrep CE engine only. The LGPL covers the engine, not Semgrep's rule packs.
# Scans mount rules/ read-only and do not use --config p/ or --config auto.
FROM semgrep/semgrep:1.181.0@sha256:81474464c1f07483ba0682a44787fd93c91397419762a04abe2bafaae396304b

COPY NOTICE /opt/vibe-sec/NOTICE
COPY rules /rules
