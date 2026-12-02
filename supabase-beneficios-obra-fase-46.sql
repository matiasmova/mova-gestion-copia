-- =====================================================================
--  MOVA Gestión — Fase 46: beneficios de la obra
--  "Lo que ganás con este trabajo": 3 o 4 beneficios (título + frase)
--  que se redactan con IA en la obra y salen en el presupuesto del cliente.
--  Se puede correr más de una vez.
-- =====================================================================
alter table public.obras add column if not exists beneficios jsonb not null default '[]'::jsonb;
