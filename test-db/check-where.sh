#!/usr/bin/env bash
# Supabase refuses DELETE and UPDATE statements without a WHERE clause
# (pg-safeupdate), even inside functions. Plain Postgres doesn't, so check here.
set -euo pipefail
cd "$(dirname "$0")/.."
bad=$(perl -0777 -ne '
  s/--[^\n]*//g;                                   # drop comments
  for my $st (split /;/) {
    next unless $st =~ /\b(delete\s+from|(?<!do\s)update\s+[\w.]+\s+set)\b/i;
    next if $st =~ /\bwhere\b/i;
    (my $one = $st) =~ s/\s+/ /g;
    print "$ARGV: $one\n";
  }' supabase/migrations/*.sql)
if [ -n "$bad" ]; then
  echo "DELETE/UPDATE without WHERE (Supabase will refuse these):" >&2
  echo "$bad" >&2
  exit 1
fi
