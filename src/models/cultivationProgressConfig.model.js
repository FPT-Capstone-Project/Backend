const pool = require('../config/db');

const configColumns = `
  config.id,
  config.mushroom_type_id,
  mushroom.name AS mushroom_name,
  config.stage_code,
  config.progress_percent,
  config.is_active,
  config.created_at,
  config.updated_at
`;

async function findAll({ mushroomTypeId, stageCode, isActive } = {}) {
  const filters = [];
  const values = [];

  if (mushroomTypeId !== undefined) {
    values.push(mushroomTypeId);
    filters.push(`config.mushroom_type_id = $${values.length}`);
  }
  if (stageCode !== undefined) {
    values.push(stageCode);
    filters.push(`config.stage_code = $${values.length}`);
  }
  if (isActive !== undefined) {
    values.push(isActive);
    filters.push(`config.is_active = $${values.length}`);
  }

  const result = await pool.query(
    `SELECT ${configColumns}
     FROM public.cultivation_progress_configs config
     INNER JOIN public.mushroom_types mushroom
       ON mushroom.mushroom_type_id = config.mushroom_type_id
     ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
     ORDER BY config.mushroom_type_id, config.stage_code`,
    values,
  );
  return result.rows;
}

async function findById(id) {
  const result = await pool.query(
    `SELECT ${configColumns}
     FROM public.cultivation_progress_configs config
     INNER JOIN public.mushroom_types mushroom
       ON mushroom.mushroom_type_id = config.mushroom_type_id
     WHERE config.id = $1`,
    [id],
  );
  return result.rows[0] || null;
}

async function create({ mushroomTypeId, stageCode, progressPercent = 0, isActive = true }) {
  const result = await pool.query(
    `WITH created AS (
       INSERT INTO public.cultivation_progress_configs (
         mushroom_type_id, stage_code, progress_percent, is_active
       )
       VALUES ($1, $2, $3, $4)
       RETURNING *
     )
     SELECT created.*, mushroom.name AS mushroom_name
     FROM created
     INNER JOIN public.mushroom_types mushroom
       ON mushroom.mushroom_type_id = created.mushroom_type_id`,
    [mushroomTypeId, stageCode, progressPercent, isActive],
  );
  return result.rows[0];
}

async function updateById(id, data) {
  const fields = [];
  const values = [];
  const allowedFields = {
    mushroomTypeId: 'mushroom_type_id',
    stageCode: 'stage_code',
    progressPercent: 'progress_percent',
    isActive: 'is_active',
  };

  for (const [key, column] of Object.entries(allowedFields)) {
    if (data[key] === undefined) continue;
    values.push(data[key]);
    fields.push(`${column} = $${values.length}`);
  }

  values.push(id);
  const result = await pool.query(
    `WITH updated AS (
       UPDATE public.cultivation_progress_configs
       SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP
       WHERE id = $${values.length}
       RETURNING *
     )
     SELECT updated.*, mushroom.name AS mushroom_name
     FROM updated
     INNER JOIN public.mushroom_types mushroom
       ON mushroom.mushroom_type_id = updated.mushroom_type_id`,
    values,
  );
  return result.rows[0] || null;
}

async function removeById(id) {
  const result = await pool.query(
    `WITH deleted AS (
       DELETE FROM public.cultivation_progress_configs
       WHERE id = $1
       RETURNING *
     )
     SELECT deleted.*, mushroom.name AS mushroom_name
     FROM deleted
     INNER JOIN public.mushroom_types mushroom
       ON mushroom.mushroom_type_id = deleted.mushroom_type_id`,
    [id],
  );
  return result.rows[0] || null;
}

module.exports = { findAll, findById, create, updateById, removeById };
