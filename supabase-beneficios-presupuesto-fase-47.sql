-- =====================================================================
--  MOVA Gestión — Fase 47: beneficios en el presupuesto (antes de la obra)
--  Mientras el trabajo está en Armando o Enviado, "Lo que ganás con este
--  trabajo" se guarda en el presupuesto. Al crear la obra se copia a la obra.
--  Se puede correr más de una vez.
-- =====================================================================
alter table public.presupuestos add column if not exists beneficios jsonb not null default '[]'::jsonb;
