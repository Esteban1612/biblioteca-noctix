'use strict';

// La seguridad real está en Supabase (RLS y reglas de Storage, ver supabase/etapa-2.sql).
// El modo admin de acá solo muestra u oculta botones: aunque alguien lo fuerce desde
// el navegador, la base rechaza cualquier cambio que no venga del usuario admin.

const $ = (selector, base = document) => base.querySelector(selector);
const $$ = (selector, base = document) => [...base.querySelectorAll(selector)];

const menu = $('#menu');
const ventana = $('#ventana');
const confirmacion = $('#confirmacion');
const buscador = $('#buscador');
const secciones = $$('.seccion');

let apps = [];
let estadoApps = 'cargando'; // cargando | listo | error
let modoAdmin = false;

/* ---------- Supabase ---------- */

const db = crearCliente();

function crearCliente() {
  const { supabaseUrl: url, supabaseClavePublica: clave } = CONFIG;
  if (!url || !clave) {
    console.warn('Falta completar supabaseUrl y supabaseClavePublica en js/config.js');
    return null;
  }
  if (esClaveSecreta(clave)) {
    console.error('La clave de js/config.js es secreta. Sacala y usá la anon key o la publishable key.');
    return null;
  }
  try {
    return supabase.createClient(url, clave);
  } catch (error) {
    console.error('Los datos de js/config.js no son válidos:', error.message);
    return null;
  }
}

function esClaveSecreta(clave) {
  if (clave.startsWith('sb_secret_')) return true;
  try {
    const datos = clave.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(datos)).role === 'service_role';
  } catch {
    return false;
  }
}

async function cargarApps() {
  let respuesta = { error: true };
  if (db) {
    let consulta = db.from('apps').select('*').order('orden').order('nombre');
    if (!modoAdmin) consulta = consulta.eq('activa', true);
    respuesta = await consulta;
  }
  if (respuesta.error) {
    // Si ya había una lista en pantalla, se conserva.
    if (estadoApps !== 'listo') estadoApps = 'error';
  } else {
    apps = respuesta.data;
    estadoApps = 'listo';
  }
  dibujar();
}

// RLS solo deja ver la fila propia: si vuelve algo, este usuario es admin.
async function esAdmin() {
  const { data, error } = await db.from('admins').select('user_id').maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

function explicarError(error) {
  const texto = `${error?.message || ''} ${error?.code || ''}`;
  if (/invalid login credentials/i.test(texto)) return 'El correo o la contraseña no son correctos.';
  if (/email not confirmed/i.test(texto)) return 'Falta confirmar ese usuario en Supabase.';
  if (/maximum allowed size|too large/i.test(texto)) return 'El archivo es más grande de lo que permite Supabase.';
  if (/mime type/i.test(texto)) return 'La carátula tiene que ser JPG, PNG o WebP.';
  if (/row-level security|42501|PGRST116|jwt/i.test(texto)) return 'No tenés permiso o se venció la sesión. Volvé a entrar como admin.';
  if (/fetch|network/i.test(texto)) return 'No hay conexión con Supabase. Probá de nuevo.';
  return 'Algo salió mal. Probá de nuevo.';
}

/* ---------- Storage ---------- */

const urlPublica = (bucket, ruta) => db.storage.from(bucket).getPublicUrl(ruta).data.publicUrl;

// Cada subida usa una ruta nueva, así nunca se pisa un archivo publicado.
async function subirArchivo(bucket, archivo) {
  const punto = archivo.name.lastIndexOf('.');
  const limpiar = (t) => normalizar(t).replace(/[^a-z0-9.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  const base = limpiar(punto > 0 ? archivo.name.slice(0, punto) : archivo.name).slice(0, 80) || 'archivo';
  const extension = punto > 0 ? limpiar(archivo.name.slice(punto + 1)) : '';
  const ruta = `${crypto.randomUUID()}/${base}${extension ? `.${extension}` : ''}`;
  const { error } = await db.storage.from(bucket).upload(ruta, archivo, { cacheControl: '31536000' });
  if (error) throw error;
  return urlPublica(bucket, ruta);
}

// Borra de Storage los archivos que ya no usa ninguna app. Las imágenes de img/ no se tocan.
async function borrarArchivos(urls) {
  let completo = true;
  for (const bucket of ['caratulas', 'descargas']) {
    const inicio = urlPublica(bucket, '');
    const rutas = urls.filter((u) => u?.startsWith(inicio)).map((u) => decodeURIComponent(u.slice(inicio.length)));
    if (!rutas.length) continue;
    const { data, error } = await db.storage.from(bucket).remove(rutas);
    if (error || data.length < rutas.length) completo = false;
  }
  if (!completo) console.warn('Quedó algún archivo sin borrar en Storage:', urls);
  return completo;
}

/* ---------- Utilidades ---------- */

const normalizar = (texto) =>
  texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

const textoFecha = (iso) =>
  new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });

const textoCantidad = (n) => `${n} ${n === 1 ? 'app' : 'apps'}`;

let relojToast;
function mostrarToast(texto) {
  const toast = $('#toast');
  toast.textContent = texto;
  // Como popover queda siempre por encima de las ventanas abiertas.
  if (toast.showPopover) {
    if (toast.matches(':popover-open')) toast.hidePopover();
    toast.showPopover();
  }
  toast.classList.add('visible');
  clearTimeout(relojToast);
  relojToast = setTimeout(() => {
    toast.classList.remove('visible');
    if (toast.hidePopover) toast.hidePopover();
  }, 3600);
}

async function copiar(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    const campo = document.createElement('textarea');
    campo.value = texto;
    campo.className = 'oculto';
    // Con una ventana modal abierta, lo de afuera no se puede enfocar.
    ($('dialog[open]') || document.body).append(campo);
    campo.select();
    const ok = document.execCommand('copy');
    campo.remove();
    return ok;
  }
}

async function compartir(titulo, url) {
  if (navigator.share) {
    try {
      await navigator.share({ title: titulo, url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  mostrarToast((await copiar(url)) ? 'Link copiado' : 'No se pudo copiar el link.');
}

const urlPagina = () => location.href.split('#')[0];

// El botón es un link real al archivo de Storage.
function prepararDescarga(boton, app) {
  const texto = $('span', boton);
  boton.href = '#';
  if (app.archivo_url) {
    // ?download hace que Supabase lo entregue como descarga y no lo abra en pantalla.
    const url = new URL(app.archivo_url);
    url.searchParams.set('download', '');
    boton.href = url.href;
  }
  boton.addEventListener('click', (e) => {
    if (!app.archivo_url) {
      e.preventDefault();
      mostrarToast(`El archivo de ${app.nombre} todavía no está disponible.`);
      return;
    }
    texto.textContent = 'Preparando...';
    setTimeout(() => {
      texto.textContent = 'Descargar';
      mostrarToast(`Empezó la descarga de ${app.nombre}`);
    }, 900);
  });
}

/* ---------- Secciones y tarjetas ---------- */

function abrirSeccion(seccion, abierta) {
  seccion.classList.toggle('abierta', abierta);
  $('.seccion-barra', seccion).setAttribute('aria-expanded', abierta);
  $('.seccion-panel', seccion).inert = !abierta;
}

function crearTarjeta(app) {
  const tarjeta = $('#t-tarjeta').content.cloneNode(true).firstElementChild;
  tarjeta.dataset.busqueda = normalizar(app.nombre);
  $('img', tarjeta).src = app.caratula_url;
  $('.tarjeta-nombre', tarjeta).textContent = app.nombre;
  $('.tarjeta-datos', tarjeta).textContent =
    `${app.activa ? '' : 'Oculta · '}Versión ${app.version} · ${app.peso}`;
  $('.tarjeta-abrir', tarjeta).addEventListener('click', () => abrirDetalle(app));

  const botonDescargar = $('.descargar', tarjeta);
  botonDescargar.setAttribute('aria-label', `Descargar ${app.nombre}`);
  prepararDescarga(botonDescargar, app);

  if (modoAdmin) {
    const editar = $('.editar', tarjeta);
    const borrar = $('.borrar', tarjeta);
    editar.setAttribute('aria-label', `Editar ${app.nombre}`);
    borrar.setAttribute('aria-label', `Borrar ${app.nombre}`);
    editar.addEventListener('click', () => abrirFormularioApp(app));
    borrar.addEventListener('click', () => pedirBorrado(app));
  } else {
    $('.tarjeta-admin', tarjeta).remove();
  }
  return tarjeta;
}

function dibujar() {
  for (const seccion of secciones) {
    const propias = apps.filter((a) => a.categoria === seccion.dataset.categoria);
    const vacia = document.createElement('p');
    vacia.className = 'grilla-vacia';
    $('.grilla', seccion).replaceChildren(...propias.map(crearTarjeta), vacia);
  }
  $('#barraAdmin').hidden = !modoAdmin;
  $$('[data-ver]', menu).forEach((item) => {
    item.hidden = (item.dataset.ver === 'admin') !== modoAdmin;
  });
  filtrar();
}

// Muestra u oculta tarjetas según la búsqueda. No abre ni cierra secciones.
function filtrar() {
  const busqueda = normalizar(buscador.value);
  let total = 0;
  for (const seccion of secciones) {
    let visibles = 0;
    for (const tarjeta of $$('.tarjeta', seccion)) {
      tarjeta.hidden = !tarjeta.dataset.busqueda.includes(busqueda);
      if (!tarjeta.hidden) visibles++;
    }
    seccion.dataset.visibles = visibles;
    $('[data-cantidad]', seccion).textContent = estadoApps === 'cargando' ? '...' : textoCantidad(visibles);
    const vacia = $('.grilla-vacia', seccion);
    vacia.hidden = visibles > 0;
    if (estadoApps === 'cargando') vacia.textContent = 'Cargando aplicaciones...';
    else if (estadoApps === 'error') vacia.textContent = 'No se pudieron cargar las aplicaciones. Probá de nuevo en un rato.';
    else if (busqueda) vacia.textContent = 'No se encontró ninguna aplicación con ese nombre.';
    else vacia.textContent = 'Todavía no hay aplicaciones en esta sección.';
    total += visibles;
  }
  $('#sinResultados').hidden = !busqueda || total > 0 || estadoApps !== 'listo';
}

function buscar() {
  filtrar();
  const hayBusqueda = normalizar(buscador.value) !== '';
  secciones.forEach((s) => abrirSeccion(s, hayBusqueda && Number(s.dataset.visibles) > 0));
}

/* ---------- Ventanas ---------- */

function abrirVentana(idPlantilla) {
  const contenido = $('#ventanaContenido');
  contenido.replaceChildren($(`#${idPlantilla}`).content.cloneNode(true));
  ventana.classList.toggle('ventana-ancha', idPlantilla === 't-detalle');
  if (!ventana.open) ventana.showModal();
  ventana.scrollTop = 0;
  return contenido;
}

function abrirDetalle(app) {
  const c = abrirVentana('t-detalle');
  const imagen = $('.detalle-caratula img', c);
  imagen.src = app.caratula_url;
  imagen.alt = `Carátula de ${app.nombre}`;
  $('.ventana-titulo', c).textContent = app.nombre;
  $('.ventana-texto', c).textContent = app.descripcion;
  $$('[data-dato]', c).forEach((dato) => {
    const campo = dato.dataset.dato;
    if (campo === 'categoria') dato.textContent = CATEGORIAS[app.categoria];
    else if (campo === 'fecha') dato.textContent = textoFecha(app.actualizado_en);
    else dato.textContent = app[campo];
  });
  prepararDescarga($('.descargar', c), app);
  $('.compartir', c).addEventListener('click', () =>
    compartir(app.nombre, `${urlPagina()}#${app.id}`));
}

function abrirContacto() {
  const c = abrirVentana('t-contacto');
  $$('[data-contacto]', c).forEach((enlace) => {
    const url = CONFIG[enlace.dataset.contacto];
    if (url) {
      enlace.href = url;
      return;
    }
    enlace.addEventListener('click', (e) => {
      e.preventDefault();
      mostrarToast('Este contacto todavía no está disponible.');
    });
  });
}

function abrirReporte() {
  const c = abrirVentana('t-error');
  $('form', c).addEventListener('submit', (e) => {
    e.preventDefault();
    // TODO: el reporte todavía no se guarda ni se envía a ningún lado.
    ventana.close();
    mostrarToast('Gracias, tu reporte quedó registrado en la demo.');
  });
}

function confirmar(titulo, texto, textoBoton, accion) {
  $('#confirmacionTitulo').textContent = titulo;
  $('#confirmacionTexto').textContent = texto;
  const boton = $('#confirmacionSi');
  boton.textContent = textoBoton;
  boton.onclick = () => {
    confirmacion.close();
    accion();
  };
  confirmacion.showModal();
}

/* ---------- Admin ---------- */

function abrirLogin() {
  const c = abrirVentana('t-login');
  const form = $('form', c);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!db) {
      mostrarToast('Falta conectar Supabase en js/config.js.');
      return;
    }
    const boton = $('[type=submit]', form);
    boton.disabled = true;
    boton.textContent = 'Entrando...';
    try {
      const { error } = await db.auth.signInWithPassword({
        email: form.elements.correo.value.trim(),
        password: form.elements.contrasena.value
      });
      if (error) throw error;
      if (!(await esAdmin())) {
        await db.auth.signOut({ scope: 'local' });
        mostrarToast('Ese usuario no es admin.');
        return;
      }
      modoAdmin = true;
      if (form.isConnected) ventana.close();
      await cargarApps();
      mostrarToast('Entraste como admin.');
    } catch (error) {
      mostrarToast(explicarError(error));
    } finally {
      form.elements.contrasena.value = '';
      boton.disabled = false;
      boton.textContent = 'Entrar';
    }
  });
}

async function salirAdmin() {
  await db.auth.signOut({ scope: 'local' }); // el evento SIGNED_OUT actualiza la página
  mostrarToast('Cerraste la sesión admin.');
}

function pedirBorrado(app) {
  confirmar('Borrar aplicación', `¿Seguro que querés borrar ${app.nombre}?`, 'Borrar', async () => {
    // Si las reglas lo impiden no hay error: simplemente no vuelve ninguna fila.
    const { error } = await db.from('apps').delete().eq('id', app.id).select('id').single();
    if (error) {
      mostrarToast(explicarError(error));
      return;
    }
    const limpio = await borrarArchivos([app.caratula_url, app.archivo_url]);
    await cargarApps();
    mostrarToast(limpio
      ? `Se borró ${app.nombre}`
      : `Se borró ${app.nombre}, pero quedaron archivos en Storage.`);
  });
}

function siguienteOrden(categoria) {
  return Math.max(0, ...apps.filter((a) => a.categoria === categoria).map((a) => a.orden)) + 1;
}

function abrirFormularioApp(app) {
  const c = abrirVentana('t-app');
  const form = $('form', c);
  const campos = form.elements;
  const vista = $('.elegida', c);
  let caratula = null;
  let archivo = null;

  $('.ventana-titulo', c).textContent = app ? 'Editar aplicación' : 'Agregar aplicación';
  $('#caratulaNombre', c).textContent = app ? 'Se mantiene la actual' : 'Ninguna carátula elegida';
  $('#archivoNombre', c).textContent = app?.archivo_url ? 'Se mantiene el actual' : 'Ningún archivo elegido';

  if (app) {
    for (const campo of ['nombre', 'categoria', 'version', 'peso', 'descripcion', 'orden']) {
      campos[campo].value = app[campo];
    }
    campos.activa.value = app.activa ? 'si' : 'no';
    $('img', vista).src = app.caratula_url;
    vista.hidden = false;
  } else {
    campos.orden.value = siguienteOrden(campos.categoria.value);
    campos.categoria.addEventListener('change', () => {
      campos.orden.value = siguienteOrden(campos.categoria.value);
    });
  }

  $('#caratulaApp', c).addEventListener('change', (e) => {
    if (!e.target.files[0]) return;
    caratula = e.target.files[0];
    $('#caratulaNombre', c).textContent = caratula.name;
    const url = URL.createObjectURL(caratula);
    const imagen = $('img', vista);
    imagen.onload = imagen.onerror = () => URL.revokeObjectURL(url);
    imagen.src = url;
    vista.hidden = false;
  });
  $('#archivoApp', c).addEventListener('change', (e) => {
    if (!e.target.files[0]) return;
    archivo = e.target.files[0];
    $('#archivoNombre', c).textContent = archivo.name;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const datos = {
      categoria: campos.categoria.value,
      orden: Number(campos.orden.value),
      activa: campos.activa.value === 'si'
    };
    for (const campo of ['nombre', 'version', 'peso', 'descripcion']) {
      datos[campo] = campos[campo].value.trim();
      if (!datos[campo]) {
        campos[campo].value = '';
        campos[campo].reportValidity();
        return;
      }
    }
    if (!app && !caratula) return mostrarToast('Elegí una carátula.');
    if (!app && !archivo) return mostrarToast('Elegí el archivo de la aplicación.');

    const boton = $('[type=submit]', form);
    const subidos = [];
    boton.disabled = true;
    try {
      if (caratula) {
        boton.textContent = 'Subiendo carátula...';
        datos.caratula_url = await subirArchivo('caratulas', caratula);
        subidos.push(datos.caratula_url);
      }
      if (archivo) {
        boton.textContent = 'Subiendo archivo...';
        datos.archivo_url = await subirArchivo('descargas', archivo);
        subidos.push(datos.archivo_url);
      }
      boton.textContent = 'Guardando...';
      const consulta = app
        ? db.from('apps').update(datos).eq('id', app.id)
        : db.from('apps').insert(datos);
      const { error } = await consulta.select('id').single();
      if (error) throw error;
    } catch (error) {
      // No se guardó: se sacan de Storage los archivos recién subidos.
      await borrarArchivos(subidos);
      boton.disabled = false;
      boton.textContent = 'Guardar';
      mostrarToast(explicarError(error));
      return;
    }

    if (app) {
      await borrarArchivos([
        caratula && app.caratula_url,
        archivo && app.archivo_url
      ].filter(Boolean));
    }
    if (form.isConnected) ventana.close();
    buscador.value = '';
    await cargarApps();
    const seccion = secciones.find((s) => s.dataset.categoria === datos.categoria);
    abrirSeccion(seccion, true);
    seccion.scrollIntoView({ block: 'start' });
    mostrarToast(app ? `Se guardaron los cambios de ${datos.nombre}` : `Se agregó ${datos.nombre}`);
  });
}

/* ---------- Eventos ---------- */

const acciones = {
  inicio: () => window.scrollTo({ top: 0 }),
  contacto: abrirContacto,
  acerca: () => abrirVentana('t-acerca'),
  seguridad: () => abrirVentana('t-seguridad'),
  privacidad: () => abrirVentana('t-privacidad'),
  compartir: () => compartir('Biblioteca Noctix', urlPagina()),
  error: abrirReporte,
  admin: abrirLogin,
  salir: salirAdmin
};

$('#abrirMenu').addEventListener('click', () => menu.showModal());

menu.addEventListener('click', (e) => {
  const item = e.target.closest('[data-accion]');
  if (!item) return;
  menu.close();
  acciones[item.dataset.accion]();
});

$$('dialog').forEach((dialogo) => {
  // Cierra con la X, con Cancelar o tocando afuera (pointerdown evita cierres al arrastrar).
  dialogo.addEventListener('pointerdown', (e) => {
    if (e.target !== dialogo) return;
    const r = dialogo.getBoundingClientRect();
    const adentro = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!adentro) {
      e.preventDefault();
      dialogo.close();
    }
  });
  $$('[data-cerrar]', dialogo).forEach((b) => b.addEventListener('click', () => dialogo.close()));
});

secciones.forEach((seccion) => {
  $('.seccion-barra', seccion).addEventListener('click', () =>
    abrirSeccion(seccion, !seccion.classList.contains('abierta')));
});

// Ojito de la contraseña: solo cambia cómo se ve el campo, no lo que tiene escrito.
ventana.addEventListener('click', (e) => {
  const ojito = e.target.closest('.ver-clave');
  if (!ojito) return;
  const campo = $('#contrasena', ventana);
  const mostrar = campo.type === 'password';
  campo.type = mostrar ? 'text' : 'password';
  ojito.setAttribute('aria-label', mostrar ? 'Ocultar contraseña' : 'Mostrar contraseña');
  $('use', ojito).setAttribute('href', mostrar ? '#i-ojo-tachado' : '#i-ojo');
});

buscador.addEventListener('input', buscar);
$('#agregarApp').addEventListener('click', () => abrirFormularioApp());

let frase = 0;
$('#mascota').addEventListener('click', () => {
  const meneo = $('.mascota-meneo');
  const globo = $('#globo');
  frase = (frase + 1) % FRASES.length;
  globo.textContent = FRASES[frase];
  for (const [elemento, clase] of [[meneo, 'meneando'], [globo, 'saltando']]) {
    elemento.classList.remove(clase);
    void elemento.offsetWidth; // reinicia la animación
    elemento.classList.add(clase);
  }
});

async function iniciar() {
  dibujar();
  if (db) {
    db.auth.onAuthStateChange((evento) => {
      if (evento !== 'SIGNED_OUT' || !modoAdmin) return;
      modoAdmin = false;
      // Supabase pide no hacer consultas adentro de este aviso.
      setTimeout(cargarApps);
    });
    try {
      const { data } = await db.auth.getSession();
      modoAdmin = Boolean(data.session) && await esAdmin();
    } catch { /* sin sesión válida se entra como visitante */ }
  }
  await cargarApps();

  // Un link compartido desde el detalle abre directamente esa aplicación.
  const compartida = apps.find((a) => a.id === location.hash.slice(1));
  if (compartida && !$('dialog[open]')) abrirDetalle(compartida);
}

iniciar();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* la página funciona igual sin PWA */ });
  });
}
