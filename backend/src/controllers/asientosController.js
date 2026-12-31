//Importacion de herramientas
const db = require('../config/db');

//Mapeos de estados entre el frontend y la base de datos
const ESTADOS_VALIDOS = ['available', 'reserved', 'sold'];
const ESTADOS_DB = { available: 'disponible', reserved: 'apartado', sold: 'vendido' };
const ESTADOS_FRONT = { disponible: 'available', apartado: 'reserved', vendido: 'sold' };
//Permite las transiciones de estados entre los diferentes estados
const TRANSICIONES_PERMITIDAS = {
  disponible: ['apartado', 'vendido'],
  apartado: ['disponible', 'vendido'],
  vendido: ['disponible', 'apartado']
};

const validarIdsAsientos = (ids) => {
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => !Number.isInteger(id) || id <= 0)) {
    return null;
  }
  return [...new Set(ids)];
};

//Función para obtener la lista de todos los asientos y el ultimo cambio que se tiene
const listarAsientos = async (req, res) => {
  try {
    //Se obtiene la lista de todos los asientos y el ultimo cambio que se tiene
    const [rows] = await db.execute(`
      SELECT
        app.id_asiento_partido AS id,
        app.id_partido AS gameId,
        p.id_torneo AS tournamentId,
        p.jornada,
        p.tipo_fase,
        p.instancia,
        CASE
          WHEN p.tipo_fase = 'jornada' THEN CONCAT('J', CAST(p.jornada AS CHAR))
          ELSE CONCAT(
            CASE p.tipo_fase
              WHEN 'cuartos' THEN 'Cuartos de final'
              WHEN 'semifinal' THEN 'Semifinal'
              WHEN 'final' THEN 'Final'
            END,
            ' - ',
            CASE p.instancia WHEN 'ida' THEN 'Ida' WHEN 'vuelta' THEN 'Vuelta' END
          )
        END AS label,
        p.nombre_partido AS title,
        p.fecha,
        CASE WHEN DATE(p.fecha) < CURDATE() THEN 1 ELSE 0 END AS gameDatePassed,
        COALESCE(t.nombre_torneo, '') AS torneo,
        t.fecha_inicio AS tournamentStart,
        CONCAT(REPLACE(f.nombre_fila, '/ Fila ', '/'), '/', a.numero_asiento) AS seat,
        LOWER(z.nombre_zona) AS zone,
        CASE app.estado WHEN 'disponible' THEN 'available' WHEN 'apartado' THEN 'reserved' WHEN 'vendido' THEN 'sold' END AS status,
        h.id_usuario AS lastUserId,
        u.nombre AS lastUser,
        h.fecha_cambio AS lastChangedAt
      FROM Asientos_Por_Partido app
      INNER JOIN Partidos p ON p.id_partido = app.id_partido
      LEFT JOIN Torneos t ON t.id_torneo = p.id_torneo
      INNER JOIN Asientos a ON a.id_asiento = app.id_asiento
      INNER JOIN Filas f ON f.id_fila = a.id_fila
      INNER JOIN Zonas z ON z.id_zona = f.id_zona
      LEFT JOIN (
        SELECT id_asiento_partido, MAX(id_historial) AS max_historial
        FROM Historial_Cambios
        GROUP BY id_asiento_partido
      ) lh ON lh.id_asiento_partido = app.id_asiento_partido
      LEFT JOIN Historial_Cambios h ON h.id_historial = lh.max_historial
      LEFT JOIN Usuarios u ON u.id_usuario = h.id_usuario
      ORDER BY (p.tipo_fase = 'jornada') DESC, p.jornada ASC, p.fecha ASC, app.id_asiento_partido ASC
    `);
    res.json(rows);
  } catch (error) {
    console.error('Error al listar asientos:', error.message);
    console.error('Detalles:', error);
    res.status(500).json({ message: 'No se pudieron cargar los asientos' });
  }
};

//Función para actualizar el estado de un asiento y registrar la modificacion
const actualizarEstado = async (req, res) => {
  const { estado } = req.body;
  const asientoId = Number(req.params.id);
  const estadoDb = ESTADOS_DB[estado];

  //Valida que los datos(Asiento, Estado) sean correctos
  if (!Number.isInteger(asientoId) || !ESTADOS_VALIDOS.includes(estado)) {
    return res.status(400).json({ message: 'Asiento o estado inválido' });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    //Consultar estado actual del asiento
    const [asientos] = await connection.execute(
      `SELECT app.estado, CASE WHEN DATE(p.fecha) < CURDATE() THEN 1 ELSE 0 END AS partido_pasado
       FROM Asientos_Por_Partido app
       INNER JOIN Partidos p ON p.id_partido = app.id_partido
       WHERE app.id_asiento_partido = ?
       FOR UPDATE`,
      [asientoId]
    );

    //Si no se encuentra el asiento
    if (asientos.length === 0) {
      await connection.rollback();
      return res.status(404).json({ message: 'Asiento no encontrado' });
    }

    if (asientos[0].partido_pasado) {
      await connection.rollback();
      return res.status(409).json({ message: 'No se pueden modificar los asientos de un partido que ya pasó' });
    }

    //Se obtiene el estado anterior del asiento
    const estadoAnterior = asientos[0].estado;
    //Verificar si el estado anterior es el mismo que el nuevo
    if (estadoAnterior === estadoDb) {
      await connection.commit();
      return res.json({ message: 'El asiento ya tiene ese estado', status: estado });
    }

    //Verificar si la transicion de estados es permitida
    if (!TRANSICIONES_PERMITIDAS[estadoAnterior]?.includes(estadoDb)) {
      await connection.rollback();
      //Manejo de errores en la transicion de estados
      return res.status(409).json({
        message: 'La transición de estado solicitada no está permitida'
      });
    }

    //Se guarda el nuevo estado del asiento
    await connection.execute(
      'UPDATE Asientos_Por_Partido SET estado = ? WHERE id_asiento_partido = ?',
      [estadoDb, asientoId]
    );

    //Se registra el cambio en la tabla de historial de cambios
    await connection.execute(
      `INSERT INTO Historial_Cambios
        (id_asiento_partido, id_usuario, estado_anterior, estado_nuevo, fecha_cambio)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [asientoId, req.usuario.id, estadoAnterior, estadoDb]
    );

    //Se confirma la transaccion de los asientos
    await connection.commit();
    //Se envia la respuesta al cliente
    res.json({ message: 'Estado actualizado', status: ESTADOS_FRONT[estadoDb] });
  } catch (error) {
    await connection.rollback();
    console.error('Error al actualizar estado del asiento:', error.message);
    res.status(500).json({ message: 'No se pudo actualizar el estado del asiento' });
  } finally {
    connection.release();
  }
};

// Actualiza varios asientos en una sola transacción y registra cada cambio.
const actualizarEstados = async (req, res) => {
  const asientoIds = validarIdsAsientos(req.body.asientoIds);
  const { estado } = req.body;
  const estadoDb = ESTADOS_DB[estado];

  if (!asientoIds || !ESTADOS_VALIDOS.includes(estado)) {
    return res.status(400).json({ message: 'La lista de asientos o el estado son inválidos' });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const placeholders = asientoIds.map(() => '?').join(', ');
    const [asientos] = await connection.execute(
      `SELECT app.id_asiento_partido AS id, app.estado,
              CASE WHEN DATE(p.fecha) < CURDATE() THEN 1 ELSE 0 END AS partido_pasado
       FROM Asientos_Por_Partido app
       INNER JOIN Partidos p ON p.id_partido = app.id_partido
       WHERE app.id_asiento_partido IN (${placeholders})
       FOR UPDATE`,
      asientoIds
    );

    if (asientos.length !== asientoIds.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Uno o más asientos no fueron encontrados' });
    }

    const asientoBloqueado = asientos.find(asiento => asiento.partido_pasado);
    if (asientoBloqueado) {
      await connection.rollback();
      return res.status(409).json({ message: 'No se pueden modificar asientos de un partido que ya pasó' });
    }

    const transicionInvalida = asientos.find(asiento =>
      asiento.estado !== estadoDb && !TRANSICIONES_PERMITIDAS[asiento.estado]?.includes(estadoDb)
    );
    if (transicionInvalida) {
      await connection.rollback();
      return res.status(409).json({
        message: `La transición de estado no está permitida para el asiento ${transicionInvalida.id}`
      });
    }

    const asientosPorActualizar = asientos.filter(asiento => asiento.estado !== estadoDb);
    for (const asiento of asientosPorActualizar) {
      await connection.execute(
        'UPDATE Asientos_Por_Partido SET estado = ? WHERE id_asiento_partido = ?',
        [estadoDb, asiento.id]
      );
      await connection.execute(
        `INSERT INTO Historial_Cambios
          (id_asiento_partido, id_usuario, estado_anterior, estado_nuevo, fecha_cambio)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [asiento.id, req.usuario.id, asiento.estado, estadoDb]
      );
    }

    await connection.commit();
    res.json({
      message: 'Estados actualizados',
      status: estado,
      updated: asientosPorActualizar.length,
      unchanged: asientos.length - asientosPorActualizar.length
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error al actualizar estados de asientos:', error.message);
    res.status(500).json({ message: 'No se pudieron actualizar los estados de los asientos' });
  } finally {
    connection.release();
  }
};

module.exports = { listarAsientos, actualizarEstado, actualizarEstados };
