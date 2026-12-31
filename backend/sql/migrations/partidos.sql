-- Ejecutar en la base configurada para el backend (DB_NAME en backend/.env).
ALTER TABLE `Partidos`
  MODIFY COLUMN `jornada` int DEFAULT NULL;

ALTER TABLE `Partidos`
  ADD COLUMN `tipo_fase` enum('jornada','cuartos','semifinal','final') NOT NULL DEFAULT 'jornada' AFTER `jornada`;

ALTER TABLE `Partidos`
  ADD COLUMN `instancia` enum('ida','vuelta') DEFAULT NULL AFTER `tipo_fase`;
