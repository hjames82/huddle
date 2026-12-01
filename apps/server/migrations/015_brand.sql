-- The product is now called Broken: the built-in bot's display name follows (Huddlebot → Brokenbot).
-- Only the name people see changes; the bot's account (email huddlebot@bots.huddle.invalid, id) stays,
-- and a name an install already changed by hand is left alone.
UPDATE users SET display_name = 'Brokenbot'
WHERE email = 'huddlebot@bots.huddle.invalid' AND is_bot AND display_name = 'Huddlebot';
