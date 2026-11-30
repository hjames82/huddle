-- ios: phones can register a native APNs device token (iOS builds made in Xcode without Expo's
-- services) instead of an Expo push token. The server pushes those straight to Apple.
ALTER TABLE push_devices
  ADD COLUMN kind text NOT NULL DEFAULT 'expo' CHECK (kind IN ('expo', 'apns')),
  -- Which APNs environment accepted the token: Xcode/Debug builds use the sandbox, TestFlight and
  -- the App Store production. NULL until the first successful push (production is tried first).
  ADD COLUMN apns_env text CHECK (apns_env IN ('production', 'sandbox'));
