-- Vínculo de acesso ao Novo Horizonte Casa dos Idosos (56.956.061/0001-81).
-- No Supabase, confira a conta em Authentication > Users.
-- Execute no SQL Editor após preencher email_acesso com o e-mail de login.
-- O usuário precisa existir no Auth, ter o e-mail confirmado e ter senha definida.

DO $$
DECLARE
  email_acesso CONSTANT text := lower(trim(''));
  usuario auth.users%ROWTYPE;
  empresa_id uuid;
  perfil_id uuid;
BEGIN
  IF email_acesso = '' THEN
    RAISE EXCEPTION 'Preencha email_acesso com o e-mail de login.';
  END IF;

  SELECT *
    INTO usuario
    FROM auth.users
    WHERE lower(email) = email_acesso
      AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conta não encontrada em Authentication > Users.';
  END IF;

  IF usuario.email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'O e-mail da conta ainda precisa ser confirmado.';
  END IF;

  IF NULLIF(usuario.encrypted_password, '') IS NULL THEN
    RAISE EXCEPTION 'A conta ainda precisa definir uma senha.';
  END IF;

  IF usuario.banned_until > now() THEN
    RAISE EXCEPTION 'A conta está bloqueada em Authentication > Users.';
  END IF;

  SELECT id
    INTO empresa_id
    FROM public.companies
    WHERE cnpj_digits = '56956061000181'
      AND active IS TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'O CNPJ do Novo Horizonte precisa estar ativo em public.companies.';
  END IF;

  INSERT INTO public.profiles AS perfil (id, full_name, email, role, company_id)
    VALUES (
      usuario.id,
      COALESCE(NULLIF(usuario.raw_user_meta_data->>'full_name', ''), 'Novo Horizonte'),
      usuario.email,
      'user',
      empresa_id
    )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email, company_id = EXCLUDED.company_id
    WHERE perfil.company_id IS NULL OR perfil.company_id = EXCLUDED.company_id
  RETURNING id INTO perfil_id;

  IF perfil_id IS NULL THEN
    RAISE EXCEPTION 'A conta já está vinculada a outro CNPJ.';
  END IF;

  RAISE NOTICE 'Conta vinculada ao Novo Horizonte. CNPJ para login: 56.956.061/0001-81.';
END;
$$;
