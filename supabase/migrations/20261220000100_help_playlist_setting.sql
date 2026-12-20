-- Help button: the owner pastes the YouTube playlist link of the ERP training videos under Administration > Settings.
-- Everyone signed in as staff can read it (the "?" button in the top bar opens it); only the owner can change it
-- (settings_write is already owner-only).
insert into public.settings (key, value) values ('help_playlist_url', '""')
on conflict (key) do nothing;

select public._policy('settings','settings_select','select',
  'public.is_owner() or key in (''company'',''currency'')
   or (public.is_staff() and key in (''require_staff_2fa'',''payment_two_approval_threshold'',''default_stage_names'',
                                     ''expense_approval_limit'',''manager_approval_limit'',''stock_adjust_approval_limit'',
                                     ''help_playlist_url''))');
