#!/usr/bin/env bash
# Turns a Raspberry Pi running Raspberry Pi OS Lite into the Time Clock
# kiosk: on power-up it signs in by itself and opens the time clock full
# screen in Chromium, with no desktop to escape to. See README, "Raspberry Pi
# instead of a tablet".
#
# Run it on the Pi as your normal user (not with sudo), with your app address:
#   curl -fsSL https://raw.githubusercontent.com/<you>/<repo>/main/scripts/raspberry-pi-kiosk.sh | bash -s -- https://<you>.github.io/<repo>/
# For another company, use its setup link (Admin -> Settings) in single quotes:
#   ... | bash -s -- 'https://<you>.github.io/<repo>/#setup=...'
# Safe to run again (for example, to change the address).

set -euo pipefail

URL="${1:-}"
TIME_ZONE="${2:-America/New_York}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

case "$URL" in
  https://*) ;;
  *) fail "Add your time clock's address after the command, e.g. ... | bash -s -- https://<you>.github.io/<repo>/" ;;
esac
# The address (or a company's setup link, .../#setup=...) goes into a script
# below, so allow only characters a web address needs.
[[ "$URL" =~ ^https://[A-Za-z0-9._~:/?#@%+=-]+$ ]] || fail "That address has unexpected characters. Copy it again (put it in single quotes)."

[ "$(id -u)" -ne 0 ] || fail "Run this as your normal user, without sudo. It asks for sudo itself when needed."
command -v apt-get >/dev/null || fail "This script is for Raspberry Pi OS."

say "1/5 Installing the kiosk software (cage and Chromium). This takes a few minutes on a Pi 3..."
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y cage
# The browser package is called chromium-browser on older Raspberry Pi OS and chromium on newer.
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y chromium-browser 2>/dev/null ||
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y chromium
BROWSER="$(command -v chromium-browser || command -v chromium || true)"
[ -n "$BROWSER" ] || fail "Chromium did not install. Check the internet connection and run this again."

say "2/5 Setting the time zone to $TIME_ZONE and keeping the clock synced..."
sudo timedatectl set-timezone "$TIME_ZONE"
sudo timedatectl set-ntp true || true

say "3/5 Signing in automatically on power-up..."
if command -v raspi-config >/dev/null; then
  sudo raspi-config nonint do_boot_behaviour B2 # console, signed in automatically
else
  fail "raspi-config not found. Is this Raspberry Pi OS?"
fi

say "4/5 Keeping the screen on..."
CMDLINE=/boot/firmware/cmdline.txt
[ -f "$CMDLINE" ] || CMDLINE=/boot/cmdline.txt
if [ -f "$CMDLINE" ] && ! grep -q 'consoleblank=0' "$CMDLINE"; then
  sudo sed -i '1 s/$/ consoleblank=0/' "$CMDLINE"
fi

say "5/5 Starting the time clock on power-up..."
LAUNCHER="$HOME/timeclock-kiosk.sh"
cat > "$LAUNCHER" <<LAUNCH
#!/usr/bin/env bash
# Opens the time clock full screen. Started from ~/.profile on the
# Pi's own screen; made by raspberry-pi-kiosk.sh.
PREFS="\$HOME/.config/chromium/Default/Preferences"
# After a power cut, start clean instead of offering to "restore pages".
[ -f "\$PREFS" ] && sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[^"]*"/"exit_type":"Normal"/' "\$PREFS"
exec cage -- "$BROWSER" \\
  --kiosk --ozone-platform=wayland \\
  --noerrdialogs --disable-infobars --no-first-run --hide-crash-restore-bubble \\
  --password-store=basic --disable-features=Translate \\
  --check-for-update-interval=31536000 \\
  "$URL"
LAUNCH
chmod +x "$LAUNCHER"

PROFILE="$HOME/.profile" # read when the Pi signs in on its own screen
touch "$PROFILE"
if ! grep -q 'timeclock-kiosk.sh' "$PROFILE"; then
  cat >> "$PROFILE" <<'PROF'

# Time Clock kiosk: on the Pi's own screen (not over SSH), open the time
# clock, and reopen it if it ever closes.
if [ -z "${WAYLAND_DISPLAY:-}" ] && [ "$(tty)" = "/dev/tty1" ]; then
  while true; do "$HOME/timeclock-kiosk.sh"; sleep 3; done
fi
PROF
fi

say "Done. Restart the Pi to open the time clock:  sudo reboot"
echo "To change things later, sign in over SSH (the kiosk only runs on the Pi's own screen)."
