-- ============================================================
-- PaliTrento Mobile & Platform QA Security/Integrity Hardening
-- Idempotent migration — safe to run in Supabase SQL Editor.
-- Preserves full compatibility with both palitrento.online web
-- and PaliTrento mobile app.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Safe non-recursive admin helper & admin profiles read
--    Fixes "Reporter: Unknown" / "User" in Admin Reports & Support
-- ------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

drop policy if exists "admin read all profiles" on public.profiles;
create policy "admin read all profiles" on public.profiles
  for select to authenticated
  using (public.is_admin());

-- ------------------------------------------------------------
-- 2. Stores INSERT RLS: require business_owner role
-- ------------------------------------------------------------
drop policy if exists "owner insert own store" on public.stores;
create policy "owner insert own store" on public.stores
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.profiles
      where id = auth.uid() and role = 'business_owner'
    )
  );

-- ------------------------------------------------------------
-- 3. Store owner edit trigger: allow resubmitting a REJECTED store
-- ------------------------------------------------------------
create or replace function public.prevent_owner_store_review_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_role text;
  v_permit_changed boolean := false;
begin
  if auth.uid() is null then
    return new;
  end if;

  select role into v_actor_role from public.profiles where id = auth.uid();
  if v_actor_role = 'admin' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.approval_status <> 'PENDING'
       or new.certificate_status <> 'NONE'
       or new.verification_status <> 'PENDING'
       or new.certificate_url is not null
       or new.verified_at is not null
       or new.is_suspended
       or new.suspension_reason is not null
       or new.admin_notes is not null then
      raise exception 'Store review fields can only be set by an administrator';
    end if;
  elsif new.approval_status is distinct from old.approval_status
     or new.certificate_status is distinct from old.certificate_status
     or new.verification_status is distinct from old.verification_status
     or new.certificate_url is distinct from old.certificate_url
     or new.verified_at is distinct from old.verified_at
     or new.is_suspended is distinct from old.is_suspended
     or new.suspension_reason is distinct from old.suspension_reason
     or new.admin_notes is distinct from old.admin_notes
     or (new.barangay_clearance_status is distinct from old.barangay_clearance_status
         and new.barangay_clearance_image_url is not distinct from old.barangay_clearance_image_url)
     or (new.cedula_status is distinct from old.cedula_status
         and new.cedula_image_url is not distinct from old.cedula_image_url)
     or (new.business_permit_status is distinct from old.business_permit_status
         and new.business_permit_image_url is not distinct from old.business_permit_image_url)
     or (new.barangay_clearance_review_note is distinct from old.barangay_clearance_review_note
         and new.barangay_clearance_image_url is not distinct from old.barangay_clearance_image_url)
     or (new.cedula_review_note is distinct from old.cedula_review_note
         and new.cedula_image_url is not distinct from old.cedula_image_url)
     or (new.business_permit_review_note is distinct from old.business_permit_review_note
         and new.business_permit_image_url is not distinct from old.business_permit_image_url) then
    raise exception 'Store review fields can only be changed by an administrator';
  end if;

  if tg_op = 'UPDATE' then
    if new.barangay_clearance_image_url is distinct from old.barangay_clearance_image_url then
      v_permit_changed := true;
      new.barangay_clearance_status := 'PENDING';
      new.barangay_clearance_review_note := null;
    end if;
    if new.cedula_image_url is distinct from old.cedula_image_url then
      v_permit_changed := true;
      new.cedula_status := 'PENDING';
      new.cedula_review_note := null;
    end if;
    if new.business_permit_image_url is distinct from old.business_permit_image_url then
      v_permit_changed := true;
      new.business_permit_status := 'PENDING';
      new.business_permit_review_note := null;
    end if;

    -- Permit replacement OR editing a previously REJECTED store re-enters PENDING review
    if v_permit_changed or old.approval_status = 'REJECTED' then
      new.approval_status := 'PENDING';
      new.certificate_status := 'NONE';
      new.verification_status := 'PENDING';
      new.verified_at := null;
      update public.business_compliance
      set is_compliant = false,
          all_documents_approved = false,
          approval_notice_acknowledged = false,
          updated_at = now()
      where store_id = old.id;
    end if;
  end if;

  return new;
end;
$$;

-- ------------------------------------------------------------
-- 4. Orders BEFORE INSERT integrity & server-side pricing
--    Prevents tampered total_price and orders against locked,
--    suspended, unapproved, or marketplace-removed listings.
-- ------------------------------------------------------------
create or replace function public.enforce_order_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prod record;
  v_locked boolean := false;
begin
  if new.quantity is null or new.quantity <= 0 then
    raise exception 'Order quantity must be greater than zero';
  end if;

  select
    p.id,
    p.store_id,
    p.current_price,
    p.in_stock,
    p.quantity as available_qty,
    p.marketplace_removed_at as prod_removed_at,
    s.approval_status,
    s.verification_status,
    s.is_suspended,
    s.marketplace_removed_at as store_removed_at
  into v_prod
  from public.products p
  join public.stores s on s.id = p.store_id
  where p.id = new.product_id
    and p.store_id = new.store_id
  limit 1;

  if not found then
    raise exception 'Product does not belong to the selected store';
  end if;

  if coalesce(v_prod.is_suspended, false)
     or v_prod.store_removed_at is not null
     or (v_prod.approval_status <> 'APPROVED' and v_prod.verification_status <> 'VERIFIED') then
    raise exception 'This store is not currently accepting reservations';
  end if;

  if v_prod.prod_removed_at is not null then
    raise exception 'This product is no longer available in the marketplace';
  end if;

  if coalesce(v_prod.in_stock, true) = false
     or (v_prod.available_qty is not null and v_prod.available_qty < new.quantity) then
    raise exception 'Insufficient stock available for this product';
  end if;

  if to_regclass('public.product_lock_states') is not null then
    select exists (
      select 1 from public.product_lock_states
      where product_id = new.product_id and is_locked = true
    ) into v_locked;
    if v_locked then
      raise exception 'This product is currently unavailable for reservation';
    end if;
  end if;

  -- Always compute total_price server-side from authoritative product price
  new.total_price := round((v_prod.current_price * new.quantity)::numeric, 2);
  return new;
end;
$$;

drop trigger if exists enforce_order_integrity_trigger on public.orders;
create trigger enforce_order_integrity_trigger
  before insert on public.orders
  for each row
  execute function public.enforce_order_integrity();

-- ------------------------------------------------------------
-- 5. Batch buyer name lookup for Seller Orders (fixes "Customer")
-- ------------------------------------------------------------
create or replace function public.get_store_order_customer_names(p_store_id uuid)
returns table(buyer_id uuid, full_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct o.buyer_id, p.full_name
  from public.orders o
  join public.stores s on s.id = o.store_id
  join public.profiles p on p.id = o.buyer_id
  where o.store_id = p_store_id
    and (
      s.user_id = (select auth.uid())
      or exists (
        select 1 from public.profiles ap
        where ap.id = (select auth.uid()) and ap.role = 'admin'
      )
    );
$$;

revoke all on function public.get_store_order_customer_names(uuid) from public, anon;
grant execute on function public.get_store_order_customer_names(uuid) to authenticated;

-- ------------------------------------------------------------
-- 6. Help & Support hardening:
--    - Fix advisories column/value mismatch in add_support_message
--    - Block replies on RESOLVED/CLOSED tickets
--    - Grant admin_update_ticket_status to authenticated with auth.uid() check
--    - Allow read_at updates on support_messages
-- ------------------------------------------------------------
create or replace function public.add_support_message(
  p_ticket_id uuid,
  p_content text,
  p_attachment_path text default null,
  p_attachment_name text default null,
  p_attachment_size bigint default null,
  p_attachment_mime text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sender_id uuid := auth.uid();
  v_is_admin boolean := false;
  v_ticket public.support_tickets%rowtype;
  v_message_id uuid;
begin
  if v_sender_id is null then
    raise exception 'Must be authenticated';
  end if;

  if p_content is null or length(trim(p_content)) = 0 then
    raise exception 'Message content is required';
  end if;

  select * into v_ticket from public.support_tickets where id = p_ticket_id;
  if not found then
    raise exception 'Ticket not found';
  end if;

  if v_ticket.status in ('RESOLVED', 'CLOSED') then
    raise exception 'This support ticket is closed and can no longer receive replies';
  end if;

  select coalesce(role = 'admin', false) into v_is_admin
  from public.profiles where id = v_sender_id;

  if v_ticket.user_id <> v_sender_id and not v_is_admin then
    raise exception 'Access denied';
  end if;

  insert into public.support_messages (
    ticket_id, sender_id, content, attachment_path, attachment_name,
    attachment_size, attachment_mime, is_from_admin
  )
  values (
    p_ticket_id, v_sender_id, trim(p_content), p_attachment_path, p_attachment_name,
    p_attachment_size, p_attachment_mime, v_is_admin
  )
  returning id into v_message_id;

  if v_is_admin then
    update public.support_tickets
    set status = 'WAITING_FOR_USER', updated_at = now()
    where id = p_ticket_id;

    insert into public.advisories (
      title, body, category, priority, published_at, created_by, recipient_id, admin_only
    )
    values (
      'Support Ticket Update',
      'An administrator has replied to your ticket: "' || v_ticket.subject || '".',
      'ANNOUNCEMENT',
      'normal',
      now(),
      v_sender_id,
      v_ticket.user_id,
      false
    );
  else
    update public.support_tickets
    set status = 'IN_PROGRESS', updated_at = now()
    where id = p_ticket_id;

    insert into public.advisories (
      title, body, category, priority, published_at, created_by, recipient_id, admin_only
    )
    select
      'Support Ticket Reply',
      'User has replied to ticket: "' || v_ticket.subject || '".',
      'ANNOUNCEMENT',
      'normal',
      now(),
      v_sender_id,
      admin_profile.id,
      true
    from public.profiles admin_profile
    where admin_profile.role = 'admin';
  end if;

  return jsonb_build_object('success', true, 'message_id', v_message_id);
end;
$$;

revoke all on function public.add_support_message(uuid, text, text, text, bigint, text) from public, anon;
grant execute on function public.add_support_message(uuid, text, text, text, bigint, text) to authenticated;

create or replace function public.admin_update_ticket_status(
  p_actor_id uuid,
  p_ticket_id uuid,
  p_status text,
  p_assigned_admin_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_id uuid := auth.uid();
  v_effective_actor uuid := coalesce(v_caller_id, p_actor_id);
  v_actor_role text;
  v_ticket public.support_tickets%rowtype;
begin
  if v_caller_id is not null and p_actor_id is not null and v_caller_id <> p_actor_id then
    raise exception 'Actor identity mismatch';
  end if;

  select role into v_actor_role from public.profiles where id = v_effective_actor;
  if v_actor_role is distinct from 'admin' then
    raise exception 'Only administrators can update ticket status';
  end if;

  select * into v_ticket from public.support_tickets where id = p_ticket_id;
  if not found then
    raise exception 'Ticket not found';
  end if;

  if p_status not in ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_USER', 'RESOLVED', 'CLOSED') then
    raise exception 'Invalid status';
  end if;

  update public.support_tickets
  set status = p_status,
      assigned_admin_id = coalesce(p_assigned_admin_id, assigned_admin_id),
      updated_at = now(),
      resolved_at = case when p_status in ('RESOLVED', 'CLOSED') then now() else null end
  where id = p_ticket_id;

  if p_status in ('RESOLVED', 'CLOSED') then
    insert into public.advisories (
      title, body, category, priority, published_at, created_by, recipient_id, admin_only
    )
    values (
      'Support Ticket ' || p_status,
      'Your support ticket "' || v_ticket.subject || '" has been marked as ' || lower(p_status) || '.',
      'ANNOUNCEMENT',
      'normal',
      now(),
      v_effective_actor,
      v_ticket.user_id,
      false
    );
  end if;

  return jsonb_build_object('success', true, 'ticket_id', p_ticket_id, 'status', p_status);
end;
$$;

revoke all on function public.admin_update_ticket_status(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.admin_update_ticket_status(uuid, uuid, text, uuid) to authenticated, service_role;

grant update (read_at) on public.support_messages to authenticated;

drop policy if exists "user mark own ticket admin messages read" on public.support_messages;
create policy "user mark own ticket admin messages read" on public.support_messages
  for update to authenticated
  using (
    is_from_admin = true
    and exists (
      select 1 from public.support_tickets t
      where t.id = support_messages.ticket_id and t.user_id = auth.uid()
    )
  )
  with check (
    is_from_admin = true
    and exists (
      select 1 from public.support_tickets t
      where t.id = support_messages.ticket_id and t.user_id = auth.uid()
    )
  );

drop policy if exists "admin mark support messages read" on public.support_messages;
create policy "admin mark support messages read" on public.support_messages
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ------------------------------------------------------------
-- 7. Mobile push tokens: allow suspended/banned users to DELETE
--    their own FCM token on sign-out so alerts stop cleanly.
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.mobile_push_tokens') is not null
     and to_regprocedure('public.is_account_active()') is not null then
    drop policy if exists "active_account_access" on public.mobile_push_tokens;
    drop policy if exists "active_account_select_push_tokens" on public.mobile_push_tokens;
    drop policy if exists "active_account_insert_push_tokens" on public.mobile_push_tokens;
    drop policy if exists "active_account_update_push_tokens" on public.mobile_push_tokens;

    create policy "active_account_select_push_tokens" on public.mobile_push_tokens
      as restrictive for select to authenticated
      using (public.is_account_active());

    create policy "active_account_insert_push_tokens" on public.mobile_push_tokens
      as restrictive for insert to authenticated
      with check (public.is_account_active());

    create policy "active_account_update_push_tokens" on public.mobile_push_tokens
      as restrictive for update to authenticated
      using (public.is_account_active())
      with check (public.is_account_active());
  end if;
end;
$$;

-- ------------------------------------------------------------
-- 8. Harden complete_google_account_registration against role
--    downgrade on admin accounts or sellers who already own a store
-- ------------------------------------------------------------
create or replace function public.complete_google_account_registration(p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  authenticated_user_id uuid := auth.uid();
  v_existing_role text;
  v_has_store boolean := false;
begin
  if authenticated_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if p_role is null or p_role not in ('customer', 'business_owner') then
    raise exception 'Invalid account type';
  end if;

  if auth.jwt() -> 'app_metadata' ->> 'provider' is distinct from 'google' then
    raise exception 'Google authentication is required';
  end if;

  select role into v_existing_role
  from public.profiles
  where id = authenticated_user_id;

  if v_existing_role = 'admin' then
    raise exception 'Administrator role cannot be modified via registration';
  end if;

  select exists (
    select 1 from public.stores where user_id = authenticated_user_id
  ) into v_has_store;

  if v_has_store and p_role <> 'business_owner' then
    raise exception 'Cannot switch away from business_owner while a store exists';
  end if;

  insert into public.profiles (id, full_name, role, avatar_url)
  select
    auth_user.id,
    coalesce(auth_user.raw_user_meta_data ->> 'full_name', auth_user.raw_user_meta_data ->> 'name'),
    p_role,
    coalesce(auth_user.raw_user_meta_data ->> 'avatar_url', auth_user.raw_user_meta_data ->> 'picture')
  from auth.users as auth_user
  where auth_user.id = authenticated_user_id
  on conflict (id) do update
  set
    role = excluded.role,
    full_name = coalesce(public.profiles.full_name, excluded.full_name),
    avatar_url = coalesce(public.profiles.avatar_url, excluded.avatar_url);

  if not found then
    raise exception 'Authenticated user was not found';
  end if;
end;
$$;

revoke all on function public.complete_google_account_registration(text) from public, anon;
grant execute on function public.complete_google_account_registration(text) to authenticated;

-- ------------------------------------------------------------
-- 9. Enforce caller identity on subscription/payment RPCs
--    (prevents arbitrary p_user_id spoofing by another user)
-- ------------------------------------------------------------
create or replace function public.verify_payment_and_activate_subscription(
  p_user_id uuid,
  p_plan_code text,
  p_payment_reference text,
  p_period_days integer default 30
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_plan subscription_plans;
  v_sub user_subscriptions;
  v_period_start timestamptz := now();
  v_period_end timestamptz := now() + (greatest(1, least(coalesce(p_period_days, 30), 365)) || ' days')::interval;
  v_free_quota integer;
  v_lifetime_free_used integer := 0;
  v_result jsonb;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'Unauthorized subscription activation request';
  end if;

  select * into v_plan from subscription_plans where code = p_plan_code and is_active = true limit 1;
  if v_plan is null then
    return jsonb_build_object('success', false, 'error', 'Invalid plan');
  end if;

  select * into v_sub from user_subscriptions where user_id = p_user_id limit 1;

  if v_sub is null then
    insert into user_subscriptions (user_id, plan_id, status, current_period_start, current_period_end, payment_reference)
    values (p_user_id, v_plan.id, 'ACTIVE', v_period_start, v_period_end, p_payment_reference)
    returning * into v_sub;
  else
    update user_subscriptions
    set plan_id = v_plan.id,
        status = 'ACTIVE',
        current_period_start = v_period_start,
        current_period_end = v_period_end,
        grace_period_ends_at = null,
        cancelled_at = null,
        payment_reference = p_payment_reference,
        updated_at = now()
    where id = v_sub.id
    returning * into v_sub;
  end if;

  v_free_quota := v_plan.free_listing_quota;

  select coalesce(lifetime_free_listings_used, 0) into v_lifetime_free_used
  from product_listing_entitlements
  where user_id = p_user_id
  order by period_start desc
  limit 1;

  insert into product_listing_entitlements (user_id, subscription_id, period_start, period_end, total_listings_allowed, lifetime_free_listings_used)
  values (p_user_id, v_sub.id, v_period_start::date, v_period_end::date,
          case when v_free_quota = -1 then 999999 else v_free_quota end,
          v_lifetime_free_used)
  on conflict (user_id, period_start) do update set
    subscription_id = excluded.subscription_id,
    period_end = excluded.period_end,
    total_listings_allowed = excluded.total_listings_allowed,
    paid_listings_count = 0,
    updated_at = now();

  insert into subscription_events (user_id, subscription_id, event_type, details)
  values (p_user_id, v_sub.id, 'CREATED', jsonb_build_object(
    'plan_code', p_plan_code,
    'payment_reference', p_payment_reference,
    'period_end', v_period_end
  ));

  insert into notification_queue (user_id, type, title, message, priority, related_entity_type, related_entity_id)
  values (p_user_id, 'PAYMENT_CONFIRMED', 'Payment Confirmed',
          format('Your %s subscription is now active until %s', v_plan.name, to_char(v_period_end, 'Mon DD, YYYY')),
          'NORMAL', 'SUBSCRIPTION', v_sub.id)
  on conflict do nothing;

  update product_lock_states
  set is_locked = false, unlocked_at = now(), payment_reference = p_payment_reference
  where user_id = p_user_id and is_locked = true and lock_reason in ('GRACE_PERIOD', 'SUBSCRIPTION_EXPIRED');

  v_result := jsonb_build_object(
    'success', true,
    'subscription', jsonb_build_object(
      'id', v_sub.id,
      'plan_code', p_plan_code,
      'plan_name', v_plan.name,
      'status', 'ACTIVE',
      'current_period_start', v_period_start,
      'current_period_end', v_period_end,
      'free_listing_quota', v_free_quota
    )
  );

  return v_result;
end; $$;

revoke all on function public.verify_payment_and_activate_subscription(uuid, text, text, integer) from public, anon;
grant execute on function public.verify_payment_and_activate_subscription(uuid, text, text, integer) to authenticated, service_role;

create or replace function public.verify_payment_and_create_featured_promo(
  p_user_id uuid,
  p_store_id uuid,
  p_payment_reference text,
  p_duration_days integer default 7
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_plan subscription_plans;
  v_sub user_subscriptions;
  v_promo featured_promotions;
  v_price_cents integer;
  v_started_at timestamptz := now();
  v_expires_at timestamptz := now() + (greatest(1, least(coalesce(p_duration_days, 7), 90)) || ' days')::interval;
  v_result jsonb;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'Unauthorized featured promotion request';
  end if;

  if not exists (
    select 1 from stores
    where id = p_store_id
      and user_id = p_user_id
      and (approval_status = 'APPROVED' or verification_status = 'VERIFIED')
      and not coalesce(is_suspended, false)
  ) then
    return jsonb_build_object('success', false, 'error', 'Store not found, not approved, or not owned by user');
  end if;

  select * into v_sub from get_user_subscription(p_user_id) limit 1;
  if v_sub is not null then
    select * into v_plan from subscription_plans where id = v_sub.plan_id;
    v_price_cents := v_plan.featured_promo_price_cents;
  else
    select * into v_plan from subscription_plans where code = 'FREE' limit 1;
    v_price_cents := v_plan.featured_promo_price_cents;
  end if;

  update featured_promotions
  set status = 'CANCELLED'
  where store_id = p_store_id and status = 'ACTIVE';

  insert into featured_promotions (store_id, user_id, subscription_id, status, price_paid_cents, started_at, expires_at, payment_reference)
  values (p_store_id, p_user_id, v_sub.id, 'ACTIVE', v_price_cents, v_started_at, v_expires_at, p_payment_reference)
  returning * into v_promo;

  insert into subscription_events (user_id, subscription_id, event_type, details)
  values (p_user_id, v_sub.id, 'FEATURED_PROMO_STARTED', jsonb_build_object(
    'promo_id', v_promo.id,
    'store_id', p_store_id,
    'price_paid_cents', v_price_cents,
    'expires_at', v_expires_at
  ));

  insert into notification_queue (user_id, type, title, message, priority, scheduled_for, related_entity_type, related_entity_id)
  values (p_user_id, 'FEATURED_PROMO_EXPIRING', 'Featured Promotion Active',
          format('Your store is now featured until %s', to_char(v_expires_at, 'Mon DD, YYYY')),
          'NORMAL', v_expires_at - interval '1 day', 'FEATURED_PROMO', v_promo.id)
  on conflict do nothing;

  v_result := jsonb_build_object(
    'success', true,
    'promotion', jsonb_build_object(
      'id', v_promo.id,
      'store_id', p_store_id,
      'price_paid_cents', v_price_cents,
      'started_at', v_started_at,
      'expires_at', v_expires_at,
      'status', 'ACTIVE'
    )
  );

  return v_result;
end; $$;

revoke all on function public.verify_payment_and_create_featured_promo(uuid, uuid, text, integer) from public, anon;
grant execute on function public.verify_payment_and_create_featured_promo(uuid, uuid, text, integer) to authenticated, service_role;

create or replace function public.verify_payment_and_unlock_products(
  p_user_id uuid,
  p_product_ids uuid[],
  p_payment_reference text
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
  v_total_price_cents integer;
  v_result jsonb;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'Unauthorized product unlock request';
  end if;

  if array_length(p_product_ids, 1) is null or array_length(p_product_ids, 1) = 0 then
    return jsonb_build_object('success', false, 'error', 'No products specified');
  end if;

  v_count := bulk_unlock_products(p_product_ids, p_user_id, p_payment_reference);
  if v_count = 0 then
    return jsonb_build_object('success', false, 'error', 'No locked products were found');
  end if;

  update products p
  set is_paid_listing = true
  where p.id = any(p_product_ids)
    and exists (
      select 1 from product_lock_states pls
      where pls.product_id = p.id
        and pls.user_id = p_user_id
        and pls.is_locked = false
        and pls.payment_reference = p_payment_reference
    );

  for i in 1..v_count loop
    perform record_product_listing(p_user_id, true);
  end loop;

  v_total_price_cents := v_count * 100;

  v_result := jsonb_build_object(
    'success', true,
    'unlocked_count', v_count,
    'total_price_cents', v_total_price_cents,
    'payment_reference', p_payment_reference
  );

  return v_result;
end; $$;

revoke all on function public.verify_payment_and_unlock_products(uuid, uuid[], text) from public, anon;
grant execute on function public.verify_payment_and_unlock_products(uuid, uuid[], text) to authenticated, service_role;

create or replace function public.record_product_listing(p_user_id uuid, p_is_paid boolean default false)
returns product_listing_entitlements language plpgsql security definer set search_path = public as $$
declare
  v_entitlement product_listing_entitlements;
begin
  if auth.uid() is not null and auth.uid() <> p_user_id and not public.is_admin() then
    raise exception 'Unauthorized product listing update';
  end if;

  v_entitlement := get_or_create_entitlement(p_user_id);

  if p_is_paid then
    update product_listing_entitlements
    set paid_listings_count = paid_listings_count + 1,
        total_listings_allowed = total_listings_allowed + 1,
        updated_at = now()
    where id = v_entitlement.id
    returning * into v_entitlement;
  else
    update product_listing_entitlements
    set lifetime_free_listings_used = lifetime_free_listings_used + 1,
        updated_at = now()
    where id = v_entitlement.id
    returning * into v_entitlement;
  end if;

  return v_entitlement;
end; $$;

revoke all on function public.record_product_listing(uuid, boolean) from public, anon;
grant execute on function public.record_product_listing(uuid, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
