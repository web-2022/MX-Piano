import {
  nombreNota, nombreConOctava, colorNota, claseNota, esTeclaNegra,
  notaAMidi, DEDO_POSICION_DO, DEDO_IZQUIERDA_POSICION_DO, usarBemoles, pasoDiatonico,
} from './notas.js';
import { Detector } from './detector.js';
import {
  tocarNota, sonidoExito, sonidoFinal, programarNota, programarClic, detenerTodo,
} from './sonido.js';
import { MUNDOS, JUEGOS, buscarLeccion } from './lecciones.js';
import { crearJuego } from './juegos.js';
import { programarCancion, acordeEnVivo, tieneMelodia } from './acompanamiento.js';
import * as voz from './voz.js';
import {
  leerArchivo, analizar, manosDisponibles, crearLecciones, cargarPartituras, guardarPartituras,
} from './partituras.js';
import { registrarPartituras } from './lecciones.js';
import { pentagramaSVG, figuraSVG } from './pentagrama.js';
import { cargarAjustes, guardarAjustes, cargarProgreso, guardarProgreso } from './almacen.js';
import * as nube from './nube.js';

const $ = (s) => document.querySelector(s);

const estado = {
  ctx: null,
  detector: new Detector(),
  micListo: false,
  ajustes: cargarAjustes(),
  progreso: cargarProgreso(),
  juego: null,
  pausa: false,   // true mientras está abierta la pregunta de salir
  memoria: {},    // datos de esta sesión (por ejemplo, la fuerza de "fuerte" y "suave")
};

// Modo para mayores de 8 años: menos voz, mundos abiertos, un poco más de velocidad.
const esGrande = () => estado.ajustes.modo === 'grandes';
function aplicarModo() {
  document.body.classList.toggle('grandes', esGrande());
  $('#consejo-etiqueta').textContent = esGrande() ? '💡 Antes de empezar' : '👨‍👩‍👧 Para el adulto';
}

const FRASES_ACIERTO = ['¡Muy bien!', '¡Genial!', '¡Bravo!', '¡Eso es!', '¡Súper!', '¡Lo lograste!'];
const FRASES_ERROR = ['¡Casi! Otra vez', '¡Uy! Prueba de nuevo', 'Tú puedes, otra vez'];
const azar = (lista) => lista[Math.floor(Math.random() * lista.length)];
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= Pantallas =================
function mostrar(id) {
  document.querySelectorAll('.pantalla').forEach((p) => p.classList.remove('activa'));
  $('#' + id).classList.add('activa');
}

// ================= Voz =================
let vozElegida = null;
function elegirVoz() {
  if (!('speechSynthesis' in window)) return;
  const voces = speechSynthesis.getVoices();
  const preferidas = ['es-PE', 'es-MX', 'es-US', 'es-419', 'es-CO', 'es-ES'];
  for (const lang of preferidas) {
    const v = voces.find((x) => x.lang.replace('_', '-') === lang);
    if (v) { vozElegida = v; return; }
  }
  vozElegida = voces.find((x) => x.lang.startsWith('es')) || null;
}
if ('speechSynthesis' in window) {
  elegirVoz();
  speechSynthesis.addEventListener?.('voiceschanged', elegirVoz);
}

// menor: frases que se repiten mucho ("Toca Re", "¡Casi!"). En el modo de 8+ no se dicen.
function decir(texto, { menor = false } = {}) {
  if (!estado.ajustes.voz || (menor && esGrande())) return Promise.resolve();
  // ¿Está grabada por el adulto? Entonces se usa su voz.
  const grabada = estado.ctx ? voz.plan(texto) : null;
  if (grabada) {
    estado.detector.silenciarHasta(Infinity);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    return voz.reproducir(estado.ctx, grabada, { aguda: estado.ajustes.vozAguda })
      .catch(() => {})
      .finally(() => estado.detector.silenciarHasta(performance.now() + 300));
  }
  if (!('speechSynthesis' in window)) return Promise.resolve();
  return new Promise((resolver) => {
    const u = new SpeechSynthesisUtterance(texto.replace(/♭/g, ' bemol').replace(/♯/g, ' sostenido'));
    u.lang = vozElegida?.lang || 'es-MX';
    if (vozElegida) u.voice = vozElegida;
    u.rate = 0.95;
    u.pitch = 1.25;
    let listo = false;
    const fin = () => {
      if (listo) return;
      listo = true;
      estado.detector.silenciarHasta(performance.now() + 300);
      resolver();
    };
    u.onend = fin;
    u.onerror = fin;
    // Si el iPad no avisa que terminó de hablar, se calcula cuánto debería durar la frase
    // (antes eran 4 s fijos: el micrófono quedaba sordo y no oía las notas).
    setTimeout(fin, Math.min(5000, 900 + texto.length * 75));
    estado.detector.silenciarHasta(Infinity); // que el micrófono no escuche la voz
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  });
}

// ================= Sonidos (silenciando el micrófono) =================
function sonar(fn, ...args) {
  if (!estado.ctx) return 0;
  const ms = fn(estado.ctx, ...args);
  estado.detector.silenciar(ms + 150);
  return ms;
}

// ================= Inicio =================
// Con cuentas activadas, primero el registro. Después, la primera vez se pregunta la edad;
// luego el botón "¡A tocar!" va directo.
// Invita y gana: si llegó con un enlace ?ref=CODIGO, se guarda para usarlo al registrarse.
const REF_URL = new URLSearchParams(location.search).get('ref');
try { if (REF_URL) localStorage.setItem('pianito-ref', REF_URL.trim().toUpperCase().slice(0, 20)); } catch { /* */ }
const refPendiente = () => { try { return localStorage.getItem('pianito-ref') || ''; } catch { return ''; } };
// Códigos de activación: enlace ?canje=PIANO-XXXX-XXXX (lo que se entrega al comprar en Hotmart, Mercado Libre, etc.)
const CANJE_URL = new URLSearchParams(location.search).get('canje');
try { if (CANJE_URL) localStorage.setItem('pianito-canje', CANJE_URL.trim().toUpperCase().slice(0, 20)); } catch { /* */ }
const canjePendiente = () => { try { return localStorage.getItem('pianito-canje') || ''; } catch { return ''; } };

function pasoInicio() {
  const pideCuenta = nube.configurada() && !nube.cuentaLocal();
  const ref = refPendiente();
  const canje = canjePendiente();
  $('#cuenta-ref').classList.toggle('oculto', !pideCuenta || !(ref || canje));
  if (canje) $('#cuenta-ref').innerHTML = `🎟️ Tienes el código <b>${canje.replace(/[<>&]/g, '')}</b>: crea tu cuenta (o entra) y se activa tu pase.`;
  else if (ref) $('#cuenta-ref').innerHTML = `🎁 Te invitó <b>${ref.replace(/[<>&]/g, '')}</b>: si compras el pase recibes ${nube.NUBE.referidos?.mesesAmigo ?? 2} meses extra.`;
  $('#form-cuenta').classList.toggle('oculto', !pideCuenta);
  $('#btn-empezar').classList.toggle('oculto', pideCuenta || !estado.ajustes.modo);
  $('#eleccion-edad').classList.toggle('oculto', pideCuenta || !!estado.ajustes.modo);
}
pasoInicio();
aplicarModo();

// ---- Registro / ingreso ----
let modoCuenta = 'registro';
function elegirModoCuenta(m) {
  modoCuenta = m;
  document.querySelectorAll('.cuenta-pestana').forEach((b) => b.classList.toggle('activa', b.dataset.cuenta === m));
  $('#form-cuenta').classList.toggle('entrando', m === 'entrar');
  $('#btn-cuenta').textContent = m === 'entrar' ? 'Entrar 🎹' : 'Crear cuenta y tocar 🎹';
  $('#btn-olvide').classList.toggle('oculto', m !== 'entrar');
  $('#cuenta-clave').autocomplete = m === 'entrar' ? 'current-password' : 'new-password';
  avisoInicio('');
}
function avisoInicio(texto, bien = false) {
  const msg = $('#mensaje-inicio');
  msg.textContent = texto;
  msg.classList.toggle('bien', bien);
}
document.querySelectorAll('.cuenta-pestana').forEach((b) => b.addEventListener('click', () => elegirModoCuenta(b.dataset.cuenta)));

$('#form-cuenta').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const correo = $('#cuenta-correo').value.trim().toLowerCase();
  const clave = $('#cuenta-clave').value;
  const nombre = $('#cuenta-nombre').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return avisoInicio('Escribe un correo válido.');
  if (clave.length < 6) return avisoInicio('La contraseña debe tener al menos 6 letras o números.');
  const boton = $('#btn-cuenta');
  boton.disabled = true;
  avisoInicio('Un momento…', true);
  try {
    if (modoCuenta === 'registro') {
      await nube.registrar(correo, clave, nombre, refPendiente());
      try { localStorage.removeItem('pianito-ref'); } catch { /* */ }
    } else {
      await nube.entrar(correo, clave);
    }
    avisoInicio('');
    pasoInicio();
    mostrarCuentaEnAjustes();
  } catch (e) {
    avisoInicio(e.message);
  } finally {
    boton.disabled = false;
  }
});

$('#btn-olvide').addEventListener('click', async () => {
  const correo = $('#cuenta-correo').value.trim().toLowerCase();
  if (!correo) return avisoInicio('Escribe tu correo y vuelve a tocar "¿Olvidaste tu contraseña?".');
  avisoInicio('Enviando el código…', true);
  try {
    await nube.olvideClave(correo);
    avisoInicio('');
    $('#clave-correo').textContent = correo;
    $('#codigo-clave').value = '';
    $('#nueva-clave').value = '';
    $('#clave-mensaje').textContent = '';
    $('#dialogo-clave').showModal();
  } catch (e) { avisoInicio(e.message); }
});

if (nube.configurada()) {
  const habiaSesion = !!nube.cuentaLocal()?.token;
  // Al abrir la app con internet se revisa si ya pagó (el permiso se da desde el panel).
  const correoAntes = nube.cuentaLocal()?.correo || '';
  nube.actualizarPerfil().then((c) => {
    mostrarCuentaEnAjustes();
    pasoInicio();
    if (habiaSesion && !c) sesionCerrada(correoAntes);
    else if ($('#pantalla-mapa').classList.contains('activa')) dibujarMapa();
  }).catch(() => {});
}
$('#btn-guardar-clave').addEventListener('click', async () => {
  const clave = $('#nueva-clave').value;
  const codigo = $('#codigo-clave').value.trim();
  const msg = $('#clave-mensaje');
  if (!/^\d{6}$/.test(codigo)) { msg.textContent = 'Escribe el código de 6 números del correo.'; return; }
  if (clave.length < 6) { msg.textContent = 'La contraseña debe tener al menos 6 letras o números.'; return; }
  msg.textContent = 'Un momento…';
  try {
    await nube.restablecerClave($('#clave-correo').textContent, codigo, clave);
    $('#dialogo-clave').close();
    avisoInicio('');
    pasoInicio();
    mostrarCuentaEnAjustes();
  } catch (e) { msg.textContent = e.message; }
});

// ---- Invita y gana ----
const R = () => nube.NUBE.referidos || { mesesAmigo: 2, mesesInvita: 2, comision: 10, minimoPago: 30, topeMesesAnio: 12 };

// En la ventana de pago: código de un amigo (solo antes del primer pago).
function mostrarCodigoEnPago(c) {
  const caja = $('#premium-codigo');
  const yaPago = !!(c?.premium || c?.venceEl);
  caja.classList.toggle('oculto', !c || (!c.invitadoPor && yaPago));
  $('#premium-codigo-msg').textContent = '';
  const ok = $('#premium-codigo-ok');
  ok.classList.toggle('oculto', !c?.invitadoPor);
  $('#premium-codigo-form').classList.toggle('oculto', !!c?.invitadoPor);
  if (c?.invitadoPor) ok.textContent = `🎁 Código ${c.invitadoPor} aplicado: al activar tu pase recibes ${R().mesesAmigo} meses extra (${12 + R().mesesAmigo} meses en total).`;
}
// Abrir la ventana de pago con la sección de canje desplegada (y el código ya escrito si vino en el enlace).
function abrirCanje(codigo = '') {
  abrirPremium();
  $('#premium-canje').open = true;
  if (codigo) $('#canje-input').value = codigo;
  $('#canje-msg').textContent = '';
}
$('#btn-canjear').addEventListener('click', async () => {
  const msg = $('#canje-msg');
  msg.classList.remove('bien');
  const codigo = $('#canje-input').value.trim();
  if (!codigo) { msg.textContent = 'Escribe el código (ej. PIANO-AB3K-7XQ2).'; return; }
  msg.textContent = 'Revisando…';
  try {
    const r = await nube.canjearCodigo(codigo);
    try { localStorage.removeItem('pianito-canje'); } catch { /* */ }
    msg.classList.add('bien');
    msg.textContent = `🎉 ¡Listo! Tienes ${r.meses} meses de pase completo, hasta el ${nube.fechaCorta(r.cuenta.venceEl)}.`;
    $('#canje-input').value = '';
    mostrarCuentaEnAjustes();
    dibujarMapa();
    setTimeout(() => $('#dialogo-premium').close(), 2500);
  } catch (e) { msg.textContent = e.message; }
});
$('#btn-canje-ajustes').addEventListener('click', () => { $('#dialogo-ajustes').close(); abrirCanje(); });

$('#btn-aplicar-codigo').addEventListener('click', async () => {
  const msg = $('#premium-codigo-msg');
  const codigo = $('#premium-codigo-input').value.trim();
  if (!codigo) { msg.textContent = 'Escribe el código que te pasó tu amigo.'; return; }
  msg.textContent = 'Revisando…';
  try {
    const c = await nube.aplicarCodigo(codigo);
    mostrarCodigoEnPago(c);
  } catch (e) { msg.textContent = e.message; }
});

function abrirInvita() {
  const c = nube.cuentaLocal();
  if (!c) return;
  pintarInvita(c);
  $('#inv-mensaje').textContent = '';
  $('#dialogo-invita').showModal();
  // Los números (amigos, meses, soles) se actualizan en segundo plano.
  nube.actualizarPerfil().then((x) => { if (x) pintarInvita(x); }).catch(() => {});
}
function pintarInvita(c) {
  const r = c.referidos || { amigos: 0, meses: 0, porCobrar: 0, cobrado: 0 };
  $('#inv-codigo').textContent = c.codigo || '…';
  const enlace = c.codigo ? nube.enlaceInvitacion(c.codigo) : nube.enlaceInvitacion('');
  const texto = `Mi hijo está aprendiendo piano con Pianito 🐸🎹, una app que escucha el piano y le enseña jugando. ` +
    `Pruébala gratis y, si compras el pase con mi código ${c.codigo}, te regalan ${R().mesesAmigo} meses extra: ${enlace}`;
  $('#btn-inv-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
  const partes = [`👪 ${r.amigos} ${r.amigos === 1 ? 'amigo se unió' : 'amigos se unieron'} con tu código`];
  if (r.meses) partes.push(`🎁 ganaste ${r.meses} meses`);
  if (r.porCobrar) partes.push(`💵 S/ ${r.porCobrar} por cobrar` + (r.porCobrar < R().minimoPago ? ` (pagamos desde S/ ${R().minimoPago})` : ' (te pagamos a fin de mes)'));
  if (r.cobrado) partes.push(`✔ S/ ${r.cobrado} cobrados`);
  $('#inv-stats').textContent = partes.join(' · ');
  const premio = c.premioReferido === 'dinero' ? 'dinero' : 'meses';
  document.querySelectorAll('[name="inv-premio"]').forEach((x) => { x.checked = x.value === premio; });
  $('#inv-yape-fila').classList.toggle('oculto', premio !== 'dinero');
  $('#inv-yape').placeholder = c.yape ? `Guardado: ${c.yape}` : '9XXXXXXXX';
}
document.querySelectorAll('[name="inv-premio"]').forEach((x) => x.addEventListener('change', () => {
  $('#inv-yape-fila').classList.toggle('oculto', x.value !== 'dinero' || !x.checked);
}));
$('#btn-inv-guardar').addEventListener('click', async () => {
  const msg = $('#inv-mensaje');
  const premio = document.querySelector('[name="inv-premio"]:checked')?.value || 'meses';
  let yape = $('#inv-yape').value.trim();
  const c = nube.cuentaLocal();
  if (premio === 'dinero' && !yape && c?.yape && c.premioReferido === 'dinero') { msg.textContent = 'Ya está guardado.'; return; }
  msg.classList.remove('bien');
  msg.textContent = 'Guardando…';
  try {
    const x = await nube.premioReferido(premio, yape);
    pintarInvita(x);
    $('#inv-yape').value = '';
    msg.classList.add('bien');
    msg.textContent = premio === 'dinero' ? '✔ Listo: recibirás S/ 10 por Yape por cada amigo.' : '✔ Listo: recibirás meses gratis por cada amigo.';
  } catch (e) { msg.textContent = e.message; }
});
$('#btn-inv-copiar').addEventListener('click', async () => {
  const codigo = nube.cuentaLocal()?.codigo;
  if (!codigo) return;
  try { await navigator.clipboard.writeText(codigo); $('#btn-inv-copiar').textContent = '✔ Copiado'; } catch { /* */ }
  setTimeout(() => { $('#btn-inv-copiar').textContent = 'Copiar'; }, 1500);
});
$('#btn-invita-ajustes').addEventListener('click', () => { $('#dialogo-ajustes').close(); abrirInvita(); });
$('#btn-invita-resultado').addEventListener('click', abrirInvita);

// La cuenta se abrió en otros dispositivos (máximo 2) o se cambió la contraseña: volver a entrar.
function sesionCerrada(correo) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  mostrar('pantalla-inicio');
  pasoInicio();
  elegirModoCuenta('entrar');
  $('#cuenta-correo').value = correo;
  avisoInicio(`Se cerró la sesión en este dispositivo: la cuenta se abrió en otros ${nube.NUBE.dispositivos} (o se cambió la contraseña). Una cuenta funciona en ${nube.NUBE.dispositivos} dispositivos a la vez. Vuelve a entrar para usarla aquí.`);
}

// ---- Desbloquear (pago con Culqi; la cuenta se activa desde el panel de administrador) ----
function abrirPremium() {
  const N = nube.NUBE;
  const c = nube.cuentaLocal();
  $('#premium-precio').textContent = N.precio;
  $('#premium-correo').textContent = c?.correo || '';
  // Pase vencido (o por vencer): el mismo pago lo renueva por un año más.
  const vencido = c?.vencido || (c?.premium && !nube.paseVigente(c));
  const dias = nube.diasDePase(c);
  $('#premium-titulo').textContent = vencido ? '⭐ Renueva tu pase completo'
    : dias !== null && dias <= 30 ? '⭐ Renueva tu pase completo' : '⭐ ¡Desbloquea todo Pianito!';
  $('#premium-estado').textContent = vencido && c.venceEl ? `Tu pase venció el ${nube.fechaCorta(c.venceEl)}.`
    : dias !== null && dias > 0 ? `Tu pase vence el ${nube.fechaCorta(c.venceEl)}. Si renuevas ahora, se suma un año desde esa fecha.` : '';
  const pagar = $('#btn-pagar');
  if (N.culqiLink) pagar.href = N.culqiLink; else pagar.removeAttribute('href');
  const hot = $('#btn-hotmart');
  if (N.hotmartLink) {
    // Llena el correo en el pago de Hotmart, así el código llega al mismo correo de la cuenta.
    hot.href = N.hotmartLink + (c?.correo ? `?email=${encodeURIComponent(c.correo)}` : '');
    hot.classList.remove('oculto');
  } else hot.classList.add('oculto');
  const wa = $('#btn-whatsapp');
  if (N.whatsapp) {
    const texto = `Hola, pagué Pianito. Mi correo es ${c?.correo || ''}`;
    wa.href = `https://wa.me/${N.whatsapp}?text=${encodeURIComponent(texto)}`;
    wa.classList.remove('oculto');
    $('#premium-paso-aviso').textContent = 'Avísanos por WhatsApp y en unos minutos activamos tu cuenta.';
  } else {
    wa.classList.add('oculto');
  }
  $('#premium-mensaje').textContent = '';
  mostrarCodigoEnPago(c);
  $('#premium-canje').open = false;
  $('#canje-msg').textContent = '';
  $('#dialogo-premium').showModal();
}
$('#btn-ya-pague').addEventListener('click', async () => {
  const msg = $('#premium-mensaje');
  msg.classList.remove('bien');
  msg.textContent = 'Revisando…';
  const { cuenta: c, avisado } = await nube.avisarPago().catch(() => ({}));
  const dias = nube.diasDePase(c);
  if (nube.paseVigente(c) && (dias === null || dias > 30)) {
    msg.classList.add('bien');
    msg.textContent = c.venceEl ? `¡Listo! Tu pase está activo hasta el ${nube.fechaCorta(c.venceEl)}. 🎉` : '¡Listo! Ya están abiertos todos los niveles. 🎉';
    mostrarCuentaEnAjustes();
    dibujarMapa();
    setTimeout(() => $('#dialogo-premium').close(), 1600);
  } else if (avisado) {
    msg.classList.add('bien');
    msg.textContent = '🙌 ¡Gracias! Ya nos llegó tu aviso. Activamos tu cuenta apenas confirmemos el pago; luego vuelve a tocar "Ya pagué" o abre la app de nuevo.';
  } else {
    msg.textContent = 'Todavía no vemos el pago activado. Espera unos minutos y vuelve a tocar.';
  }
});

// Panel de administrador dentro de la app: una pestaña más, solo para cuentas de administrador.
function abrirPanelAdmin() {
  const cont = $('#paneladmin');
  // Se vuelve a cargar cada vez, así la lista de cuentas está al día.
  cont.innerHTML = '<iframe class="marco-admin" src="admin.html?embebido=1" title="Panel de administrador"></iframe>';
}
function mostrarPestanaAdmin() {
  const esAdmin = nube.configurada() && !!nube.cuentaLocal()?.esAdmin;
  const pestana = $('[data-pestana="paneladmin"]');
  pestana.classList.toggle('oculto', !esAdmin);
  if (!esAdmin && pestana.classList.contains('activa')) $('[data-pestana="mapa"]').click();
  if (!esAdmin) $('#paneladmin').innerHTML = '';
}

function mostrarCuentaEnAjustes() {
  mostrarPestanaAdmin();
  const c = nube.cuentaLocal();
  const caja = $('#aj-cuenta');
  caja.classList.toggle('oculto', !nube.configurada() || !c);
  if (!c) return;
  $('#aj-cuenta-correo').textContent = c.correo + (c.nombre ? ` (${c.nombre})` : '');
  const vigente = nube.paseVigente(c);
  const dias = nube.diasDePase(c);
  $('#aj-cuenta-plan').textContent = vigente
    ? (c.venceEl ? `⭐ Pase completo hasta el ${nube.fechaCorta(c.venceEl)}` : '⭐ Pase completo: todos los niveles abiertos')
    : c.venceEl ? `Tu pase venció el ${nube.fechaCorta(c.venceEl)}. Ahora: las ${nube.NUBE.clasesGratis} primeras clases y los juegos`
    : `Gratis: las ${nube.NUBE.clasesGratis} primeras clases y los juegos`;
  const boton = $('#btn-desbloquear-cuenta');
  boton.textContent = vigente ? '⭐ Renovar un año' : c.venceEl ? '⭐ Renovar el pase' : '⭐ Desbloquear todo';
  // Se muestra si no tiene pase, si venció o si le queda un mes o menos.
  boton.classList.toggle('oculto', vigente && (dias === null || dias > 30));
  $('#btn-invita-ajustes').classList.toggle('oculto', !c.codigo);
}
mostrarCuentaEnAjustes();
$('#btn-desbloquear-cuenta').addEventListener('click', () => { $('#dialogo-ajustes').close(); abrirPremium(); });
$('#btn-salir-cuenta').addEventListener('click', async () => {
  await nube.salir();
  $('#dialogo-ajustes').close();
  mostrar('pantalla-inicio');
  elegirModoCuenta('entrar');
  pasoInicio();
});

document.querySelectorAll('.boton-edad').forEach((b) => {
  b.addEventListener('click', () => {
    estado.ajustes.modo = b.dataset.modo;
    if (b.dataset.modo === 'grandes') estado.ajustes.notaReferencia = false;
    guardarAjustes(estado.ajustes);
    aplicarModo();
    $('#eleccion-edad').classList.add('oculto');
    $('#btn-empezar').classList.remove('oculto');
    arrancar();
  });
});

$('#btn-empezar').addEventListener('click', arrancar);

async function arrancar() {
  const msg = $('#mensaje-inicio');
  msg.textContent = '';
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    estado.ctx = estado.ctx || new Ctx();
    await estado.ctx.resume();
  } catch {
    msg.textContent = 'Este navegador no permite sonido. Prueba con Safari o Chrome.';
    return;
  }

  // Desbloquea la voz en iPad (debe hablar por primera vez tras un toque).
  if (estado.ajustes.voz) decir('¡Hola! Vamos a tocar piano.');

  if (!estado.micListo && !estado.ajustes.tecladoPantalla) {
    try {
      await estado.detector.iniciar(estado.ctx);
      estado.micListo = true;
    } catch (e) {
      msg.textContent = 'No pude usar el micrófono. Revisa el permiso del navegador, ' +
        'o activa "teclado de la pantalla" en ⚙️ para probar sin piano.';
      estado.ajustes.tecladoPantalla = true;
      guardarAjustes(estado.ajustes);
      await esperar(2500);
    }
  }
  aplicarAjustesDetector();
  dibujarMapa();
  mostrar('pantalla-mapa');
  // Llegó con un enlace de canje: se abre la ventana con el código ya escrito.
  if (canjePendiente() && nube.cuentaLocal()) abrirCanje(canjePendiente());
}

document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  // Al volver a la app: ¿sigue abierta la sesión (máx. 2 dispositivos) y el pase al día?
  if (nube.configurada() && nube.cuentaLocal()?.token) {
    const correo = nube.cuentaLocal().correo;
    nube.actualizarPerfil().then((c) => {
      mostrarCuentaEnAjustes();
      // (si está en medio de una clase, no se interrumpe: se pedirá entrar la próxima vez)
      if (!c && !$('#pantalla-juego')?.classList.contains('activa')) sesionCerrada(correo);
      else if (c && $('#pantalla-mapa').classList.contains('activa')) dibujarMapa();
    }).catch(() => {});
  }
  if (estado.ctx?.state === 'suspended') estado.ctx.resume();
  // En iPad, al volver a la app el micrófono puede haberse cortado: se vuelve a abrir.
  if (estado.micListo && estado.detector.necesitaReiniciar()) {
    try { await estado.detector.iniciar(estado.ctx); } catch { /* se intenta en el próximo toque */ }
  }
});

// ================= Mapa =================
function estrellasDe(id) {
  return estado.progreso.estrellas[id] || 0;
}

function botonParada(leccion, { bloqueada, siguiente, est }) {
  const boton = document.createElement('button');
  boton.className = 'parada';
  if (leccion.premio) boton.classList.add('premio');
  if (bloqueada) boton.classList.add('bloqueada');
  if (siguiente) boton.classList.add('siguiente');
  if (est > 0) boton.classList.add('hecha');
  boton.setAttribute('aria-label', bloqueada ? `${leccion.titulo} (bloqueada)` : leccion.titulo);
  boton.innerHTML = `
    <span class="piedra">
      <span class="emoji">${bloqueada ? '🔒' : leccion.emoji}</span>
      ${siguiente ? '<img class="rana-aqui" src="img/rana.png" alt="">' : ''}
    </span>
    <span class="estrellas">${[1, 2, 3].map((n) => `<i class="${n <= est ? 'ganada' : ''}">★</i>`).join('')}</span>
    <span class="nombre">${leccion.titulo}</span>`;
  return boton;
}

function dibujarMapa() {
  const mapa = $('#mapa');
  mapa.innerHTML = '';
  // Aviso cuando al pase le quedan 15 días o menos.
  const dias = nube.diasDePase(nube.cuentaLocal());
  if (dias !== null && dias > 0 && dias <= 15) {
    const aviso = document.createElement('button');
    aviso.className = 'aviso-vence';
    aviso.innerHTML = `⏰ Tu pase completo vence en <b>${dias} ${dias === 1 ? 'día' : 'días'}</b>. Toca aquí para renovarlo (el año nuevo se suma, no pierdes días).`;
    aviso.addEventListener('click', abrirPremium);
    mapa.appendChild(aviso);
  }
  let anteriorCompletada = true;
  let siguienteMarcada = false;
  let total = 0;
  let botonSiguiente = null;

  // Modo 8+: un mundo entero se abre cuando el anterior tiene al menos 3 lecciones con estrellas.
  let mundoAbierto = true;

  for (const mundo of MUNDOS) {
    const abiertoEste = mundoAbierto;
    const conEstrellas = mundo.lecciones.filter((l) => estrellasDe(l.id) > 0).length;
    mundoAbierto = conEstrellas >= Math.min(3, mundo.lecciones.length);
    if (mundo.etapa) {
      const letrero = document.createElement('h2');
      letrero.className = 'letrero-etapa';
      letrero.textContent = mundo.etapa;
      mapa.appendChild(letrero);
    }
    const seccion = document.createElement('section');
    const mundoDePago = mundo.lecciones.every((l) => !leccionPermitida(l.id));
    seccion.className = 'mundo' + (mundoDePago ? ' premium' : '');
    seccion.style.setProperty('--color-mundo', mundo.color);
    const ganadas = mundo.lecciones.reduce((sum, l) => sum + estrellasDe(l.id), 0);
    seccion.innerHTML = `
      <header class="mundo-cabecera">
        <span class="mundo-emoji">${mundo.emoji || '🎵'}</span>
        <h2>${mundo.titulo}<small>Nivel ${mundo.nivel}</small></h2>
        <span class="mundo-estrellas">★ ${ganadas}/${mundo.lecciones.length * 3}</span>
      </header>`;
    const camino = document.createElement('div');
    camino.className = 'camino';

    for (const leccion of mundo.lecciones) {
      const est = estrellasDe(leccion.id);
      total += est;
      const dePago = !leccionPermitida(leccion.id);
      const bloqueada = dePago || (!estado.ajustes.desbloquearTodo &&
        (esGrande() ? !abiertoEste : !anteriorCompletada));
      const siguiente = !bloqueada && est === 0 && !siguienteMarcada;
      if (siguiente) siguienteMarcada = true;
      const boton = botonParada(leccion, { bloqueada, siguiente, est });
      if (dePago) boton.classList.add('premium');
      if (siguiente) botonSiguiente = boton;
      boton.addEventListener('click', () => {
        if (dePago) { abrirPremium(); return; }
        if (bloqueada) {
          sacudir(boton);
          if (esGrande()) globoMapa(boton, 'Gana estrellas en 3 lecciones del mundo anterior');
          else decir('Primero termina la lección anterior');
          return;
        }
        empezarLeccion(leccion.id);
      });
      camino.appendChild(boton);
      anteriorCompletada = est > 0;
    }
    seccion.appendChild(camino);
    mapa.appendChild(seccion);
  }
  for (const juego of JUEGOS) total += estrellasDe(juego.id);
  $('#total-estrellas').textContent = `⭐ ${total}`;
  dibujarParque();

  // Llevar la vista hasta la próxima lección, para que el niño no tenga que buscarla.
  if (botonSiguiente && !$('#mapa').classList.contains('oculto')) {
    requestAnimationFrame(() => botonSiguiente.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }
}

// Aviso corto escrito (modo 8+: en vez de hablar).
function globoMapa(el, texto) {
  const aviso = $('#ayuda-padres');
  aviso.textContent = texto;
  aviso.classList.add('visible');
  setTimeout(() => {
    aviso.classList.remove('visible');
    aviso.textContent = 'Adulto: mantén presionado ⚙️';
  }, 2400);
}

function dibujarParque() {
  const parque = $('#parque');
  parque.innerHTML = `<p class="parque-intro">🐸 ¡Juegos para practicar! Se abren a medida que avanzas en el viaje.</p>`;
  const rejilla = document.createElement('div');
  rejilla.className = 'rejilla-juegos';
  let nuevos = 0;
  for (const juego of JUEGOS) {
    const est = estrellasDe(juego.id);
    // Los juegos son gratis: sin el pase completo se abren todos (sus clases de antes están cerradas);
    // con el pase, se abren a medida que avanza en el viaje.
    const abierto = estado.ajustes.desbloquearTodo || estrellasDe(juego.requiere) > 0 || !leccionPermitida(juego.requiere);
    if (abierto && est === 0) nuevos++;
    const req = buscarLeccion(juego.requiere);
    const tarjeta = document.createElement('button');
    tarjeta.className = 'tarjeta-juego';
    if (!abierto) tarjeta.classList.add('bloqueada');
    tarjeta.innerHTML = `
      <span class="juego-emoji">${abierto ? juego.emoji : '🔒'}</span>
      <span class="nombre">${juego.titulo}</span>
      <span class="estrellas">${[1, 2, 3].map((n) => `<i class="${n <= est ? 'ganada' : ''}">★</i>`).join('')}</span>
      ${abierto ? '' : `<small>Se abre con: ${req?.titulo || ''}</small>`}`;
    tarjeta.addEventListener('click', () => {
      if (!abierto) {
        sacudir(tarjeta);
        decir('Este juego se abre más adelante en tu viaje');
        return;
      }
      empezarLeccion(juego.id);
    });
    rejilla.appendChild(tarjeta);
  }
  parque.appendChild(rejilla);
  const pestana = $('[data-pestana="parque"]');
  pestana.dataset.nuevos = nuevos || '';
}

document.querySelectorAll('.pestana').forEach((p) => {
  p.addEventListener('click', () => {
    document.querySelectorAll('.pestana').forEach((x) => x.classList.toggle('activa', x === p));
    const ver = p.dataset.pestana;
    for (const id of ['mapa', 'parque', 'partituras', 'paneladmin']) $('#' + id).classList.toggle('oculto', ver !== id);
    if (ver === 'mapa') dibujarMapa();
    if (ver === 'partituras') dibujarPartituras();
    if (ver === 'paneladmin') abrirPanelAdmin();
  });
});

// ================= Partituras (MusicXML) =================
estado.partituras = cargarPartituras();
registrarPartituras(estado.partituras);

function dibujarPartituras(mensaje = '') {
  const cont = $('#partituras');
  cont.innerHTML = `
    <div class="partituras-cabecera">
      <button id="btn-agregar-partitura" class="boton-grande">➕ Agregar partitura</button>
      <p class="parque-intro">Partituras en formato <b>MusicXML</b> (.musicxml o .mxl), por ejemplo exportadas desde
        MuseScore, que es gratis. Cada pocos compases se crea una lección. Funcionan mejor las piezas sencillas.</p>
      ${mensaje ? `<p class="partituras-mensaje">${mensaje}</p>` : ''}
    </div>`;
  cont.querySelector('#btn-agregar-partitura').addEventListener('click', () => $('#archivo-partitura').click());

  // Biblioteca de partituras gratis: se agregan con un toque.
  const biblioteca = document.createElement('section');
  biblioteca.className = 'biblioteca-gratis';
  biblioteca.innerHTML = '<h3>🎁 Partituras gratis</h3><div class="biblioteca-lista"></div>';
  const lista = biblioteca.querySelector('.biblioteca-lista');
  for (const p of PARTITURAS_GRATIS) {
    const ya = estado.partituras.some((x) => x.archivoGratis === p.archivo);
    const b = document.createElement('button');
    b.className = 'tarjeta-gratis' + (ya ? ' agregada' : '');
    b.innerHTML = `<span class="tg-titulo">${escaparHtml(p.titulo)}</span><span class="tg-nivel">${ya ? '✓ Agregada' : p.nivel}</span>`;
    b.disabled = ya;
    b.addEventListener('click', () => { partituraGratisPendiente = p.archivo; agregarPartituraGratis(p); });
    lista.appendChild(b);
  }
  cont.appendChild(biblioteca);

  if (!estado.partituras.length) {
    const vacio = document.createElement('p');
    vacio.className = 'partituras-vacio';
    vacio.textContent = '🐸 Todavía no hay partituras. ¡Agrega la primera!';
    cont.appendChild(vacio);
  }
  for (const partitura of estado.partituras) {
    const seccion = document.createElement('section');
    seccion.className = 'mundo';
    seccion.style.setProperty('--color-mundo', '#ede9fe');
    const ganadas = partitura.lecciones.reduce((s, l) => s + estrellasDe(l.id), 0);
    seccion.innerHTML = `
      <header class="mundo-cabecera">
        <span class="mundo-emoji">📄</span>
        <h2>${escaparHtml(partitura.titulo)}<small>${escaparHtml([partitura.compositor, partitura.detalle].filter(Boolean).join(' · '))}</small></h2>
        <span class="mundo-estrellas">★ ${ganadas}/${partitura.lecciones.length * 3}</span>
        <button class="boton-icono borrar-partitura" aria-label="Borrar partitura">🗑</button>
      </header>`;
    const camino = document.createElement('div');
    camino.className = 'camino';
    partitura.lecciones.forEach((l) => {
      const boton = botonParada(l, { bloqueada: false, siguiente: false, est: estrellasDe(l.id) });
      boton.addEventListener('click', () => empezarLeccion(l.id));
      camino.appendChild(boton);
    });
    seccion.appendChild(camino);
    seccion.querySelector('.borrar-partitura').addEventListener('click', () => {
      if (!confirm(`¿Borrar "${partitura.titulo}" y sus lecciones?`)) return;
      estado.partituras = estado.partituras.filter((p) => p !== partitura);
      guardarPartituras(estado.partituras);
      registrarPartituras(estado.partituras);
      dibujarPartituras();
    });
    cont.appendChild(seccion);
  }
}

function escaparHtml(t) {
  return String(t || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

$('#archivo-partitura').addEventListener('change', (e) => {
  const archivo = e.target.files[0];
  e.target.value = '';
  if (archivo) procesarPartitura(archivo);
});

// Partituras gratis que vienen con la app (carpeta partituras/ del sitio; obras de dominio público).
const PARTITURAS_GRATIS = [
  { archivo: '01-estrellita.musicxml', titulo: 'Estrellita, ¿dónde estás?', nivel: 'Muy fácil' },
  { archivo: '08-oda-a-la-alegria-dos-manos.musicxml', titulo: 'Oda a la alegría (Beethoven)', nivel: 'Muy fácil' },
  { archivo: '09-las-mananitas.musicxml', titulo: 'Las Mañanitas', nivel: 'Fácil' },
  { archivo: '02-cancion-de-cuna-brahms.musicxml', titulo: 'Canción de cuna (Brahms)', nivel: 'Fácil' },
  { archivo: '07-minueto-en-sol-petzold.musicxml', titulo: 'Minueto en Sol (Petzold)', nivel: 'Fácil' },
  { archivo: '03-canon-pachelbel.musicxml', titulo: 'Canon en Re (Pachelbel)', nivel: 'Intermedio' },
  { archivo: '04-greensleeves.musicxml', titulo: 'Greensleeves', nivel: 'Intermedio' },
  { archivo: '05-para-elisa.musicxml', titulo: 'Para Elisa (Beethoven)', nivel: 'Intermedio' },
  { archivo: '06-preludio-bach.musicxml', titulo: 'Preludio en Do (Bach)', nivel: 'Avanzado' },
];
async function agregarPartituraGratis(p) {
  try {
    const resp = await fetch('partituras/' + p.archivo);
    if (!resp.ok) throw new Error();
    procesarPartitura(new File([await resp.blob()], p.archivo));
  } catch {
    dibujarPartituras('⚠️ No pude descargar la partitura. Revisa la conexión a internet.');
  }
}

let partituraGratisPendiente = null;
async function procesarPartitura(archivo) {
  let analisis;
  try {
    analisis = analizar(await leerArchivo(archivo));
    if (!analisis.notas.length) throw new Error('La partitura no tiene notas.');
  } catch (error) {
    dibujarPartituras(`⚠️ ${escaparHtml(error.message || 'No pude leer ese archivo.')}`);
    return;
  }
  const manos = manosDisponibles(analisis);
  const dlg = $('#dialogo-partitura');
  $('#pt-titulo').value = analisis.titulo;
  $('#pt-resumen').textContent = `${analisis.compases.length} compases · ${analisis.notas.length} notas · compás ${analisis.compas.pulsos}/${analisis.compas.unidad}`
    + (analisis.compositor ? ` · ${analisis.compositor}` : '');
  const radios = [...document.querySelectorAll('[name="pt-mano"]')];
  radios.forEach((r) => {
    const posible = r.value === 'ambas' ? manos.derecha && manos.izquierda : manos[r.value];
    r.disabled = !posible;
    r.parentElement.classList.toggle('desactivado', !posible);
  });
  (radios.find((r) => r.value === 'derecha' && !r.disabled) || radios.find((r) => !r.disabled)).checked = true;
  const actualizarModos = () => {
    const ambas = document.querySelector('[name="pt-mano"]:checked')?.value === 'ambas';
    document.querySelectorAll('[name="pt-modo"]').forEach((r) => { r.disabled = ambas; });
  };
  radios.forEach((r) => { r.onchange = actualizarModos; });
  actualizarModos();
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'crear') return;
    try {
      const partitura = crearLecciones(analisis, {
        titulo: $('#pt-titulo').value.trim() || analisis.titulo,
        mano: document.querySelector('[name="pt-mano"]:checked').value,
        modo: document.querySelector('[name="pt-modo"]:checked').value,
      });
      if (partituraGratisPendiente === archivo.name) partitura.archivoGratis = archivo.name;
      estado.partituras.push(partitura);
      if (!guardarPartituras(estado.partituras)) throw new Error('No hay espacio para guardar la partitura en este iPad.');
      registrarPartituras(estado.partituras);
      const n = partitura.lecciones.length;
      dibujarPartituras(`✅ Listo: ${n} ${n === 1 ? 'lección creada' : 'lecciones creadas'}.`);
    } catch (error) {
      dibujarPartituras(`⚠️ ${escaparHtml(error.message)}`);
    }
  }, { once: true });
}

// ================= Efectos =================
function sacudir(el) {
  if (!el) return;
  el.classList.remove('sacudir');
  void el.offsetWidth;
  el.classList.add('sacudir');
}

// Estrellitas que salen disparadas desde un elemento (premio de cada acierto).
function chispas(el) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const simbolos = ['✦', '★', '✨', '♪'];
  for (let i = 0; i < 10; i++) {
    const c = document.createElement('span');
    c.className = 'chispa';
    c.textContent = simbolos[i % simbolos.length];
    const ang = (i / 10) * Math.PI * 2 + Math.random() * 0.4;
    const dist = 70 + Math.random() * 60;
    c.style.left = `${cx}px`;
    c.style.top = `${cy}px`;
    c.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    c.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    c.style.color = ['#facc15', '#f472b6', '#22c55e', '#38bdf8', '#a855f7'][i % 5];
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 800);
  }
}

function confeti() {
  const cont = $('#confeti');
  cont.innerHTML = '';
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colores = ['#f43f5e', '#f97316', '#facc15', '#22c55e', '#06b6d4', '#8b5cf6', '#ec4899'];
  for (let i = 0; i < 60; i++) {
    const p = document.createElement('i');
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colores[i % colores.length];
    p.style.animationDelay = `${Math.random() * 0.8}s`;
    p.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
    p.style.setProperty('--giro', `${(Math.random() * 2 - 1) * 720}deg`);
    p.style.setProperty('--deriva', `${(Math.random() * 2 - 1) * 80}px`);
    cont.appendChild(p);
  }
  setTimeout(() => { cont.innerHTML = ''; }, 4500);
}

// ================= Teclado en pantalla =================
function dibujarTeclado([desde, hasta] = [60, 72]) {
  const teclado = $('#teclado');
  teclado.innerHTML = '';
  const blancas = [];
  for (let m = desde; m <= hasta; m++) if (!esTeclaNegra(m)) blancas.push(m);
  teclado.classList.toggle('ancho', blancas.length > 10);

  blancas.forEach((m) => {
    const t = document.createElement('div');
    t.className = 'tecla-blanca';
    if (m === 60) t.classList.add('do-central');
    t.dataset.midi = m;
    t.style.setProperty('--color', colorNota(m));
    t.innerHTML = `<span class="pegatina"></span>${nombreNota(m)}`;
    teclado.appendChild(t);
  });

  for (let m = desde; m <= hasta; m++) {
    if (!esTeclaNegra(m)) continue;
    const indiceBlancaAnterior = blancas.indexOf(m - 1);
    const t = document.createElement('div');
    t.className = 'tecla-negra';
    t.dataset.midi = m;
    const fraccion = (indiceBlancaAnterior + 1 - 0.3) / blancas.length;
    t.style.left = `calc(6px + (100% - 12px) * ${fraccion})`;
    t.style.width = `calc((100% - 12px) * ${0.6 / blancas.length})`;
    teclado.appendChild(t);
  }

  teclado.querySelectorAll('[data-midi]').forEach((t) => {
    t.addEventListener('pointerdown', (e) => {
      if (!estado.ajustes.tecladoPantalla) return;
      const midi = Number(t.dataset.midi);
      // Abajo en la tecla = fuerte, arriba = suave (para las lecciones de fuerte y suave).
      const r = t.getBoundingClientRect();
      const fuerza = r.height ? Math.max(0.05, Math.min(1, (e.clientY - r.top) / r.height)) : 0.5;
      const enRitmo = estado.juego?.ritmo?.corriendo;
      if (enRitmo) programarNota(estado.ctx, midi, estado.ctx.currentTime, 0.4, estado.juego.ritmo.nodos);
      else if (estado.ctx) {
        tocarNota(estado.ctx, midi, 0.6, 0.12 + fuerza * 0.3);
        estado.detector.silenciar(750); // que el micrófono (si está activo) no oiga el parlante
      }
      estado.detector.simular(midi, fuerza);
      const soltar = (ev) => {
        if (ev.pointerId !== e.pointerId) return; // con varios dedos, solo el que se levantó
        window.removeEventListener('pointerup', soltar);
        window.removeEventListener('pointercancel', soltar);
        estado.detector.simularFin(midi);
      };
      window.addEventListener('pointerup', soltar);
      window.addEventListener('pointercancel', soltar);
    });
  });
}

function teclaDe(midi) {
  // La tecla exacta; si no está en pantalla, la misma nota en otra octava.
  const exacta = $(`#teclado [data-midi="${midi}"]`);
  if (exacta) return exacta;
  const clase = claseNota(midi);
  return [...document.querySelectorAll('#teclado [data-midi]')]
    .find((t) => claseNota(Number(t.dataset.midi)) === clase);
}

function marcarTecla(midi, clase, ms = 450) {
  const t = teclaDe(midi);
  if (!t) return;
  t.classList.add(clase);
  setTimeout(() => t.classList.remove(clase), ms);
}

function iluminarObjetivo(midi) {
  document.querySelectorAll('#teclado .objetivo').forEach((t) => t.classList.remove('objetivo'));
  if (midi != null) teclaDe(midi)?.classList.add('objetivo');
}

// ================= Utilidades de la lección =================
const vistaDe = (l) => l.vista || 'circulo';
const mostrarNombreDe = (l) => l.mostrarNombre !== false;
const coloresDe = (l) => l.colores !== false;

function manoDe(leccion, midi) {
  if (leccion.mano === 'ambas') return midi < 60 ? 'izquierda' : 'derecha';
  return leccion.mano || 'derecha';
}

function dedoDe(leccion, midi, indice) {
  if (leccion.dedos) return leccion.dedos[indice];
  // Otra posición de cinco dedos (por ejemplo, posición de Sol: pulgar en Sol4).
  if (leccion.posicion) {
    const paso = pasoDiatonico(midi) - pasoDiatonico(notaAMidi(leccion.posicion));
    if (paso < 0 || paso > 4) return null;
    return manoDe(leccion, midi) === 'izquierda' ? 5 - paso : paso + 1;
  }
  const tabla = manoDe(leccion, midi) === 'izquierda' ? DEDO_IZQUIERDA_POSICION_DO : DEDO_POSICION_DO;
  return tabla[claseNota(midi)];
}

function textoDedo(leccion, midi, indice) {
  if (leccion.tipo === 'buscar' && leccion.mano !== 'izquierda') return '';
  const dedo = dedoDe(leccion, midi, indice);
  const mano = manoDe(leccion, midi);
  const prefijo = leccion.mano === 'ambas' || mano === 'izquierda'
    ? (mano === 'izquierda' ? 'izq · ' : 'der · ')
    : '';
  if (!dedo) return prefijo ? prefijo.replace(' · ', '') : '';
  return `${prefijo}dedo ${dedo}`;
}

function esAcierto(leccion, tocada, objetivo) {
  if (claseNota(tocada) !== claseNota(objetivo)) return false;
  if (leccion.octavaEstricta) return tocada === objetivo;
  if (leccion.registro) return (tocada < 60) === (objetivo < 60);
  return true;
}

// Dibuja la nota pedida: círculo de color o nota en el pentagrama.
function mostrarObjetivo(midi, indice) {
  const j = estado.juego;
  const l = j.leccion;
  const enPentagrama = vistaDe(l) === 'pentagrama';
  $('#pentagrama').classList.toggle('oculto', !enPentagrama);
  $('#nota-objetivo').classList.toggle('oculto', enPentagrama);

  if (midi == null) {
    // Silencio (modo ritmo)
    if (enPentagrama) $('#pentagrama').innerHTML = pentagramaSVG(null, { clave: l.clave, armadura: l.armadura });
    else {
      $('#nota-objetivo').style.setProperty('--color', '#cbd5e1');
      $('#nota-nombre').textContent = '🤫';
      $('#nota-dedo').textContent = '';
    }
    return;
  }

  if (enPentagrama) {
    const pent = $('#pentagrama');
    pent.innerHTML = pentagramaSVG(midi, {
      armadura: l.armadura,
      clave: l.clave, colores: coloresDe(l), mostrarNombre: mostrarNombreDe(l),
    });
    pent.classList.remove('aparece');
    void pent.offsetWidth;
    pent.classList.add('aparece');
  } else {
    const circulo = $('#nota-objetivo');
    circulo.style.setProperty('--color', colorNota(midi));
    $('#nota-nombre').textContent = nombreNota(midi);
    $('#nota-dedo').textContent = textoDedo(l, midi, indice);
    circulo.classList.remove('aparece');
    void circulo.offsetWidth;
    circulo.classList.add('aparece');
  }
}

// ================= Juego =================
// Tipos que dibuja su propio módulo (js/juegos.js y js/expresion.js) dentro de #escenario.
const TIPOS_JUEGO = ['atrapa', 'eco', 'carrera', 'dinamica', 'articulacion', 'acordes', 'improvisa'];
const esMiniJuego = (l) => TIPOS_JUEGO.includes(l.tipo);

// Lectura a primera vista: una melodía nueva cada vez, que avanza por grados y saltos pequeños.
// generar: { notas: [...], largo: 8, saltoMax: 2, empezar: 'Do4', terminar: 'Do4' }
function melodiaNueva({ notas, largo = 8, saltoMax = 2, empezar, terminar }) {
  const escala = notas.map(notaAMidi).sort((a, b) => a - b);
  let i = empezar ? escala.indexOf(notaAMidi(empezar)) : Math.floor(Math.random() * escala.length);
  if (i < 0) i = 0;
  const lista = [escala[i]];
  for (let k = 1; k < largo; k++) {
    const paso = Math.floor(Math.random() * (2 * saltoMax + 1)) - saltoMax || (Math.random() < 0.5 ? -1 : 1);
    i = Math.max(0, Math.min(escala.length - 1, i + paso));
    lista.push(escala[i]);
  }
  if (terminar) lista[lista.length - 1] = notaAMidi(terminar);
  return lista;
}

function generarObjetivos(leccion) {
  if (leccion.tipo === 'ritmo' || esMiniJuego(leccion)) return [];
  if (leccion.generar) return melodiaNueva(leccion.generar);
  const notas = leccion.notas.map(notaAMidi);
  if (leccion.tipo === 'cancion') return notas;
  const cantidad = Math.round(leccion.cantidad * (esGrande() ? 1.25 : 1));
  if (leccion.tipo === 'buscar') return Array(cantidad).fill(notas[0]);
  const lista = [];
  for (let i = 0; i < cantidad; i++) {
    let n;
    do { n = azar(notas); } while (notas.length > 1 && n === lista[lista.length - 1]);
    lista.push(n);
  }
  return lista;
}

// ¿La clase es de las gratis o la cuenta ya pagó? (los juegos y las partituras no son clases del viaje)
const ORDEN_CLASES = MUNDOS.flatMap((m) => m.lecciones.map((l) => l.id));
function leccionPermitida(id) {
  const i = ORDEN_CLASES.indexOf(id);
  return i < 0 || nube.leccionAbierta(i);
}

async function empezarLeccion(id) {
  if (!leccionPermitida(id)) { abrirPremium(); return; }
  detenerRitmo();
  estado.juego?.minijuego?.detener();
  const leccion = buscarLeccion(id);
  estado.detector.dejarDeVigilar();
  usarBemoles(leccion.bemoles); // Si♭ en vez de La♯ en las lecciones con bemoles
  estado.juego = {
    leccion,
    objetivos: generarObjetivos(leccion),
    indice: 0,
    errores: 0,
    erroresNota: 0,
    esperando: false,
    ritmo: null,
  };
  const j = estado.juego;
  const esRitmo = leccion.tipo === 'ritmo';
  const esJuego = esMiniJuego(leccion);

  $('#pantalla-juego').dataset.modo = leccion.tipo;
  $('#juego-titulo').textContent = `${leccion.emoji} ${leccion.titulo}`;
  $('#btn-escuchar').textContent = esRitmo ? '🔊 Escuchar el ritmo' : leccion.tipo === 'eco' ? '🔊 Otra vez' : '🔊 Escuchar';
  $('#pulso').classList.toggle('oculto', !esRitmo);
  $('#velocidad').classList.toggle('oculto', !esRitmo);
  marcarVelocidad();
  $('#escenario').classList.toggle('oculto', !esJuego);
  $('#btn-cancion').classList.toggle('oculto', leccion.tipo !== 'cancion' || !!leccion.generar);
  pararCancion();
  $('#escenario').innerHTML = '';
  dibujarTeclado(leccion.teclado);
  iluminarObjetivo(null);
  globo('¡Hola!');

  if (esJuego) {
    $('#progreso-juego').innerHTML = '';
    $('#progreso-juego').className = 'progreso-juego';
    $('#nota-objetivo').classList.add('oculto');
    $('#pentagrama').classList.add('oculto');
    j.minijuego = crearJuego(leccion, apiJuego(j));
  } else if (esRitmo) {
    prepararRitmo();
    mostrarObjetivo(j.ritmo.eventos[0].midi, 0);
  } else {
    dibujarProgreso();
    mostrarObjetivo(j.objetivos[0], 0);
  }
  mostrar('pantalla-juego');

  if (leccion.consejo) {
    $('#consejo-texto').textContent = leccion.consejo;
    const dlg = $('#dialogo-consejo');
    dlg.showModal();
    await new Promise((r) => dlg.addEventListener('close', r, { once: true }));
  }
  if (estado.juego !== j) return;

  if (esJuego) {
    j.minijuego.iniciar();
    return;
  }

  if (esRitmo) {
    await decir('Primero escucha. Después te toca a ti.');
    if (estado.juego !== j) return;
    await correrRitmo(true);
    if (estado.juego !== j) return;
    globo('¡Ahora tú!');
    await decir('¡Ahora tú! Cuenta conmigo.');
    if (estado.juego !== j) return;
    await correrRitmo(false);
    return;
  }

  if (leccion.tipo === 'cancion') {
    await decir(vistaDe(leccion) === 'pentagrama'
      ? '¡Vamos a leer una canción!'
      : '¡Vamos a tocar una canción! Sigue los colores.');
  }
  presentarObjetivo();
}

// Lo que la app ofrece a los mini-juegos (js/juegos.js).
function apiJuego(j) {
  const activo = () => estado.juego === j;
  return {
    escenario: $('#escenario'),
    decir: (t, opciones) => (activo() ? decir(t, opciones) : Promise.resolve()),
    esperar,
    globo: (t) => { if (activo()) globo(t); },
    animarMascota: (c) => { if (activo()) animarMascota(c); },
    marcarTecla,
    iluminarObjetivo,
    mostrarObjetivo: (midi, i) => { if (activo()) mostrarObjetivo(midi, i); },
    sacudirObjetivo: () => sacudir($('#nota-objetivo')),
    sacudir,
    memoria: estado.memoria,
    esPantalla: () => !!estado.ajustes.tecladoPantalla,
    verificarAcorde: (esperadas, opciones) => estado.detector.verificarAcorde(esperadas, { ...opciones, pedal: conPedal(j) }),
    conPedal: () => conPedal(j) && estado.micListo && !estado.ajustes.tecladoPantalla,
    vigilar: (esperadas, alOir, opciones) => { if (activo()) estado.detector.vigilar(esperadas, alOir, opciones); },
    dejarDeVigilar: () => estado.detector.dejarDeVigilar(),
    antesDelGolpe: () => estado.detector.bufAntes,
    // Fondo para improvisar: los acordes suenan solo con el teclado de la pantalla o con audífonos
    // (ajuste "acompañar"); con el micrófono abierto suena un clic suave, que no se confunde con notas.
    fondo: (midis, segundos) => {
      if (!activo() || !estado.ctx) return;
      const nodos = estado.nodosVivo || (estado.nodosVivo = []);
      if (estado.ajustes.tecladoPantalla || estado.ajustes.acompanarVivo) {
        midis.forEach((m, k) => programarNota(estado.ctx, m, estado.ctx.currentTime + 0.02, segundos * 0.95, nodos, k ? 0.06 : 0.12));
      } else {
        programarClic(estado.ctx, estado.ctx.currentTime + 0.02, true, nodos, 0.6);
      }
    },
    esAcierto: (tocada, objetivo) => esAcierto(j.leccion, tocada, objetivo),
    contarError: () => { j.errores++; },
    chispas,
    escuchando: () => estado.detector.escuchando,
    pausado: () => estado.pausa,
    sonar: (tipo, midi, dur) => {
      if (!activo()) return 0;
      return tipo === 'exito' ? sonar(sonidoExito) : sonar(tocarNota, midi, dur);
    },
    terminar: (opciones) => { if (activo()) terminarLeccion(opciones); },
  };
}

function dibujarProgreso() {
  const j = estado.juego;
  const l = j.leccion;
  const cont = $('#progreso-juego');
  cont.innerHTML = '';
  cont.className = 'progreso-juego';
  j.objetivos.forEach((m, i) => {
    const el = document.createElement('div');
    if (l.tipo === 'cancion') {
      el.className = 'burbuja';
      el.style.setProperty('--color', coloresDe(l) ? colorNota(m) : '#64748b');
      el.textContent = mostrarNombreDe(l) ? nombreNota(m) : '♪';
      if (l.mano === 'ambas' && m < 60) el.classList.add('izq');
    } else {
      el.className = 'nenufar';
      if (i === j.indice) el.innerHTML = '<img src="img/rana.png" alt="">';
    }
    if (i < j.indice) el.classList.add('hecho');
    if (i === j.indice) el.classList.add('actual');
    cont.appendChild(el);
  });
}

function globo(texto) {
  $('#globo').textContent = texto;
}

function animarMascota(clase) {
  const m = $('#mascota-juego');
  m.classList.remove('feliz', 'animo');
  void m.getBoundingClientRect(); // reinicia la animación
  m.classList.add(clase);
}

async function presentarObjetivo() {
  const j = estado.juego;
  if (!j) return;
  const l = j.leccion;
  const midi = j.objetivos[j.indice];
  j.erroresNota = 0;
  j.esperando = false;

  mostrarObjetivo(midi, j.indice);
  dibujarProgreso();
  iluminarObjetivo(l.ayudaVisual ? midi : null);

  // Mientras Ranita habla o toca la nota de ejemplo, el micrófono no escucha (para no oírse a sí
  // misma). Para que el niño no toque "en el vacío", eso se hace solo la primera vez que aparece
  // cada nota en la lección; después basta con el globo y la tecla que brilla.
  j.presentadas = j.presentadas || new Set();
  const primeraVez = !j.presentadas.has(midi);
  j.presentadas.add(midi);
  const nombre = mostrarNombreDe(l) ? nombreNota(midi) : null;

  if (l.tipo !== 'cancion') {
    globo(nombre ? `¡Toca ${nombre}!` : '¿Qué nota es?');
    if (primeraVez) {
      await decir(nombre ? `Toca ${nombre}` : 'Toca esta nota', { menor: true });
      if (estado.ajustes.notaReferencia) await esperar(sonar(tocarNota, midi, 0.8));
    }
  } else {
    globo(vistaDe(l) === 'pentagrama' ? '¡Lee la canción!' : '¡Sigue la canción!');
  }

  if (estado.juego === j) {
    j.esperando = true;
    vigilarConPedal(j);
  }
}

// Modo pedal: la app vigila la nota pedida (no depende de oír el golpe).
function vigilarConPedal(j) {
  if (!usaPedal(j, 'mic') || !estado.micListo) return;
  const indice = j.indice;
  const objetivo = j.objetivos[indice];
  const l = j.leccion;
  estado.detector.vigilar([objetivo], (instante) => {
    if (estado.juego === j && j.esperando && j.indice === indice) alRecibirNota(objetivo, 0, 'mic', instante);
  }, { cualquierOctava: !l.registro && !l.octavaEstricta });
}

function objetivoVisible() {
  return $('#nota-objetivo').classList.contains('oculto') ? $('#pentagrama') : $('#nota-objetivo');
}

async function alRecibirNota(midi, frecuencia, origen, instante, fuerza) {
  const j = estado.juego;
  if (!j || estado.pausa || !$('#pantalla-juego').classList.contains('activa')) return;
  if (j.leccion.tipo === 'ritmo') {
    notaEnRitmo(midi, origen, instante);
    return;
  }
  if (j.minijuego) {
    j.minijuego.nota(midi, origen, fuerza, instante);
    return;
  }
  if (!j.esperando) return;

  const l = j.leccion;
  const objetivo = j.objetivos[j.indice];

  if (esAcierto(l, midi, objetivo)) {
    j.esperando = false;
    if (l.tipo === 'cancion' && estado.ajustes.acompanarVivo && estado.ctx) {
      acordeEnVivo(estado.ctx, l, j.indice, estado.nodosVivo || (estado.nodosVivo = []));
    }
    marcarTecla(midi, 'acierto');
    animarMascota('feliz');
    chispas(objetivoVisible());
    globo(azar(FRASES_ACIERTO));
    j.indice++;

    if (j.indice >= j.objetivos.length) {
      await esperar(400);
      terminarLeccion();
      return;
    }
    // El sonido de premio deja el micrófono sordo ~0,7 s: suena solo cada 4 aciertos.
    if (l.tipo !== 'cancion' && j.indice % 4 === 0) await esperar(sonar(sonidoExito));
    else await esperar(120);
    presentarObjetivo();
    return;
  }

  j.errores++;
  j.erroresNota++;
  marcarTecla(midi, 'error');
  animarMascota('animo');
  sacudir(objetivoVisible());

  // Nota correcta pero en la octava equivocada (la otra mano).
  const otraMano = claseNota(midi) === claseNota(objetivo);
  const nombreObj = nombreNota(objetivo);

  if (j.erroresNota === 3) {
    globo(`Mira la tecla que brilla: ${nombreObj}`);
    iluminarObjetivo(objetivo);
    j.esperando = false;
    await decir(`Busca ${nombreObj}. Mira la tecla que brilla.`);
    if (estado.ajustes.notaReferencia) await esperar(sonar(tocarNota, objetivo));
    if (estado.juego === j) j.esperando = true;
    return;
  }

  if (otraMano) {
    const texto = objetivo < 60 ? '¡Bien la nota! Pero más abajo, con la izquierda' : '¡Bien la nota! Pero más arriba, con la derecha';
    globo(texto);
    j.esperando = false;
    await decir(texto, { menor: true });
    if (estado.juego === j) j.esperando = true;
    return;
  }

  globo(l.tipo === 'cancion' ? '¡Casi! Busca la nota' : azar(FRASES_ERROR));
  if (j.erroresNota === 1 && l.tipo !== 'cancion') {
    j.esperando = false;
    await decir('¡Casi! Otra vez', { menor: true });
    if (estado.juego === j) j.esperando = true;
  }
}

function calcularEstrellas(errores, total) {
  if (errores <= 1) return 3;
  if (errores <= Math.ceil(total * 0.3)) return 2;
  return 1;
}

function totalNotas(j) {
  const l = j.leccion;
  if (l.tipo === 'ritmo') return j.ritmo.eventos.filter((e) => e.midi != null).length;
  if (l.tipo === 'atrapa') return l.cantidad;
  if (l.tipo === 'eco') return l.rondas.reduce((a, b) => a + b, 0);
  if (l.tipo === 'carrera') return l.meta;
  if (l.tipo === 'dinamica' || l.tipo === 'articulacion') return l.secuencia?.length || l.cantidad;
  if (l.tipo === 'acordes') return l.cantidad || l.acordes.length;
  if (l.tipo === 'improvisa') return l.meta;
  return j.objetivos.length;
}

// opciones (mini-juegos): { estrellas, titulo, frase }
function terminarLeccion(opciones = {}) {
  const j = estado.juego;
  j.minijuego?.detener();
  iluminarObjetivo(null);
  // Ritmo sin ninguna nota a tiempo: no hay estrellas (y no se abre la siguiente lección).
  const nada = j.leccion.tipo === 'ritmo' && !j.ritmo.eventos.some((e) => e.estado === 'bien' || e.estado === 'perfecto');
  const estrellas = nada ? 0 : opciones.estrellas ?? calcularEstrellas(j.errores, totalNotas(j));
  const id = j.leccion.id;
  estado.progreso.estrellas[id] = Math.max(estrellasDe(id), estrellas);
  guardarProgreso(estado.progreso);

  $('#resultado-titulo').textContent = opciones.titulo
    || (estrellas === 3 ? '¡Perfecto!' : estrellas === 2 ? '¡Muy bien!' : estrellas === 1 ? '¡Lo lograste!' : '¡Probemos otra vez!');
  $('#resultado-estrellas').innerHTML = [1, 2, 3]
    .map((n, i) => `<span class="${n <= estrellas ? '' : 'apagada'}" style="animation-delay:${i * 0.25}s">⭐</span>`)
    .join('');
  $('#btn-orquesta').classList.toggle('oculto', !tieneMelodia(j.leccion));
  $('#btn-orquesta').textContent = '🎻 Escuchar mi canción con orquesta';
  // Invita y gana: a veces, tras una clase perfecta (cuando la familia está contenta).
  $('#btn-invita-resultado').classList.toggle('oculto', !(estrellas === 3 && nube.cuentaLocal()?.codigo && Math.random() < 0.35));
  mostrar('pantalla-resultado');
  if (estrellas > 0) confeti();
  sonar(sonidoFinal);
  const frase = estrellas === 3 ? '¡Perfecto! Tres estrellas'
    : estrellas === 0 ? '¡Probemos otra vez! Toca junto con los clics'
      : `¡Muy bien! Ganaste ${estrellas} ${estrellas === 1 ? 'estrella' : 'estrellas'}`;
  decir(opciones.frase ? `${opciones.frase} ${frase}` : frase);
}

// ================= Modo ritmo =================
const TOLERANCIA_MS = 350;    // qué tan antes o después se acepta una nota
const PERFECTO_MS = 150;
const DEMORA_CONFIRMACION_MS = 260; // lo que puede tardar en llegar el aviso de una nota encimada
const LATENCIA_MIC_MS = 40;   // demora del micrófono del iPad en entregar el sonido (el golpe ya se mide aparte)
const CUENTA = 4;             // pulsos de cuenta antes de empezar

function prepararRitmo() {
  const j = estado.juego;
  let t = 0;
  const eventos = j.leccion.figuras.map(([nota, tiempos]) => {
    const e = { midi: nota ? notaAMidi(nota) : null, tiempos, inicio: t, estado: 'pendiente' };
    t += tiempos;
    return e;
  });
  // Ventana para aceptar cada nota: más estrecha si hay corcheas, para no confundir notas vecinas.
  const minimo = Math.min(...eventos.map((e) => e.tiempos));
  j.ritmo = { eventos, total: t, corriendo: false, demo: false, nodos: [], actual: -1, minimo };
  dibujarCarril();
}

function dibujarCarril() {
  const j = estado.juego;
  const l = j.leccion;
  const { eventos, total } = j.ritmo;
  const cont = $('#progreso-juego');
  cont.className = 'progreso-juego carril';
  cont.innerHTML = '';

  const pista = document.createElement('div');
  pista.className = 'pista';
  eventos.forEach((e, i) => {
    const b = document.createElement('div');
    b.className = 'bloque';
    b.dataset.i = i;
    b.style.flexGrow = e.tiempos;
    const color = e.midi == null ? '#94a3b8' : colorNota(e.midi);
    b.style.setProperty('--color', color);
    b.innerHTML = `${figuraSVG(e.tiempos, { color, silencio: e.midi == null })}
      <span>${e.midi == null || !mostrarNombreDe(l) ? '&nbsp;' : nombreNota(e.midi)}</span>`;
    const enCompas = e.inicio / (l.compas || 4);
    if (e.inicio > 0 && Math.abs(enCompas - Math.round(enCompas)) < 1e-6) b.classList.add('compas');
    pista.appendChild(b);
  });
  const cursor = document.createElement('div');
  cursor.className = 'cursor';
  cursor.id = 'cursor-ritmo';
  pista.appendChild(cursor);
  cont.appendChild(pista);
  j.ritmo.total = total;
}

function estadoBloque(i, clase) {
  const b = $(`#progreso-juego .bloque[data-i="${i}"]`);
  if (!b) return;
  b.classList.remove('bien', 'perfecto', 'fallo', 'actual');
  if (clase) b.classList.add(clase);
}

function detenerRitmo() {
  const r = estado.juego?.ritmo;
  if (!r) return;
  r.corriendo = false;
  detenerTodo(r.nodos);
}

// Ejecuta el ritmo. demo = true: la app toca el ejemplo; false: evalúa al niño.
function correrRitmo(demo) {
  const j = estado.juego;
  const r = j.ritmo;
  const ctx = estado.ctx;
  if (!ctx) return Promise.resolve();
  detenerTodo(r.nodos);

  // Las duraciones se miden en negras. "pulso" es cada cuántas negras suena un clic
  // (1 normalmente; 1,5 en 6/8, donde el pulso es la negra con puntillo). "tempo" = clics por minuto.
  const pulso = j.leccion.pulso || 1;
  const velocidad = estado.ajustes.velocidadRitmo || 1;
  const beatMs = 60000 / (j.leccion.tempo * velocidad * (esGrande() ? 1.15 : 1)) / pulso; // ms por negra
  r.beatMs = beatMs;
  r.tolerancia = Math.min(TOLERANCIA_MS, beatMs * r.minimo * 0.45);
  const compas = j.leccion.compas || 4;  // negras por compás (6/8 = 3)
  const luces = Math.max(1, Math.round(compas / pulso));
  r.demo = demo;
  r.corriendo = true;
  r.actual = -1;
  j.errores = 0;
  r.eventos.forEach((e, i) => { e.estado = 'pendiente'; estadoBloque(i, null); });

  // Programar clics y (en el ejemplo) las notas con el reloj de audio, que es preciso.
  const margen = 0.25;
  const ctxInicio = ctx.currentTime + margen;
  const msPulso = pulso * beatMs;
  r.inicio = performance.now() + margen * 1000 + CUENTA * msPulso; // momento del primer pulso del ritmo
  const pulsosTotales = CUENTA + Math.ceil(r.total / pulso);
  // Subdivisión: "ti-ti" (2 por pulso) o, en 6/8, "ti-ti-ti" (3 por pulso)
  const partes = pulso === 1.5 ? 3 : 2;
  for (let k = 0; k < pulsosTotales; k++) {
    const acento = k < CUENTA ? k === 0 : ((k - CUENTA) * pulso) % compas === 0;
    programarClic(ctx, ctxInicio + (k * msPulso) / 1000, acento, r.nodos);
    if ((j.leccion.subdividir || pulso === 1.5) && k >= CUENTA) {
      for (let p = 1; p < partes; p++) programarClic(ctx, ctxInicio + ((k + p / partes) * msPulso) / 1000, false, r.nodos, 0.25);
    }
  }
  if (demo) {
    for (const e of r.eventos) {
      if (e.midi == null) continue;
      const cuando = ctxInicio + (CUENTA * msPulso + e.inicio * beatMs) / 1000;
      programarNota(ctx, e.midi, cuando, (e.tiempos * beatMs) / 1000 * 0.9, r.nodos);
    }
    estado.detector.silenciarHasta(r.inicio + r.total * beatMs + 600);
  }

  globo(demo ? 'Escucha...' : 'Prepárate...');
  const pulsos = [...document.querySelectorAll('#pulso span')];

  return new Promise((resolver) => {
    let ultimoPulso = null;
    const cuadro = () => {
      if (estado.juego !== j || !r.corriendo) { resolver(); return; }
      const ahora = performance.now();
      const t = (ahora - r.inicio) / beatMs; // pulsos desde el inicio (negativo = cuenta)

      // Luces del pulso
      const numPulso = Math.floor(t / pulso + CUENTA);
      if (numPulso !== ultimoPulso && numPulso >= 0) {
        ultimoPulso = numPulso;
        const luz = numPulso < CUENTA ? numPulso % 4 : (numPulso - CUENTA) % luces;
        pulsos.forEach((p, i) => p.classList.toggle('activo', i === luz));
        if (t < 0) globo(String(numPulso + 1));
        else if (numPulso === CUENTA) globo(demo ? '♪ ♪ ♪' : '¡Ya!');
        $('#mascota-juego').classList.toggle('pulso-salto', numPulso % 2 === 0);
      }

      // Cursor
      const cursor = $('#cursor-ritmo');
      if (cursor) cursor.style.left = `${Math.max(0, Math.min(1, t / r.total)) * 100}%`;

      // Nota actual (la próxima que hay que tocar)
      const actual = r.eventos.findIndex((e) => e.estado === 'pendiente' && (t - e.inicio) * beatMs <= r.tolerancia);
      if (actual !== r.actual) {
        if (r.actual >= 0 && r.eventos[r.actual].estado === 'pendiente') estadoBloque(r.actual, null);
        r.actual = actual;
        if (actual >= 0) {
          estadoBloque(actual, 'actual');
          const m = r.eventos[actual].midi;
          mostrarObjetivo(m, actual);
          iluminarObjetivo(demo || j.leccion.ayudaVisual !== false ? m : null);
        }
      }

      // Notas que pasaron sin tocarse
      if (!demo) {
        r.eventos.forEach((e, i) => {
          if (e.estado !== 'pendiente') return;
          // Se espera un poco más que la ventana: cuando la nota anterior todavía suena, el detector
          // tarda ~200 ms en confirmar cuál se tocó (la puntuación usa el momento real del golpe).
          if ((t - e.inicio) * beatMs > r.tolerancia + DEMORA_CONFIRMACION_MS) {
            if (e.midi == null) { e.estado = 'silencio'; estadoBloque(i, 'bien'); return; }
            e.estado = 'fallo';
            j.errores++;
            estadoBloque(i, 'fallo');
            animarMascota('animo');
            globo('¡Sigue! No te detengas');
          }
        });
      } else {
        r.eventos.forEach((e, i) => {
          if (e.estado === 'pendiente' && t >= e.inicio + e.tiempos) { e.estado = 'demo'; estadoBloque(i, null); }
        });
      }

      // ¿Terminó?
      if (t >= r.total + 0.3) {
        r.corriendo = false;
        pulsos.forEach((p) => p.classList.remove('activo'));
        iluminarObjetivo(null);
        resolver();
        if (!demo) setTimeout(() => { if (estado.juego === j) terminarLeccion(); }, 500);
        return;
      }
      requestAnimationFrame(cuadro);
    };
    requestAnimationFrame(cuadro);
  });
}

function notaEnRitmo(midi, origen, instante = performance.now()) {
  const j = estado.juego;
  const r = j.ritmo;
  if (!r?.corriendo || r.demo) return;
  // "instante" es el momento del golpe de la tecla (no cuando terminó de reconocerse).
  const latencia = origen === 'mic' ? (estado.ajustes.latenciaMic ?? LATENCIA_MIC_MS) : 0;
  const momento = instante - latencia;
  const t = (momento - r.inicio) / r.beatMs;

  // La nota pendiente más cercana en el tiempo
  let mejor = -1;
  let distancia = Infinity;
  r.eventos.forEach((e, i) => {
    if (e.estado !== 'pendiente' || e.midi == null) return;
    const d = Math.abs(t - e.inicio) * r.beatMs;
    if (d <= r.tolerancia && d < distancia) { mejor = i; distancia = d; }
  });
  if (mejor < 0) {
    // Fuera de la ventana: se avisa si fue un poquito antes o tarde (antes no se decía nada
    // y parecía que el iPad no había oído la nota).
    let cerca = null;
    r.eventos.forEach((e) => {
      if (e.estado !== 'pendiente' || e.midi == null) return;
      const d = (t - e.inicio) * r.beatMs;
      if (Math.abs(d) <= r.tolerancia * 2.5 && (!cerca || Math.abs(d) < Math.abs(cerca))) cerca = d;
    });
    if (cerca != null) globo(cerca > 0 ? '¡Un poquito tarde!' : '¡Un poquito antes!');
    return;
  }
  // El micrófono de cada iPad tarda distinto: la demora se ajusta sola con cada nota a tiempo.
  if (origen === 'mic') {
    const desfase = (t - r.eventos[mejor].inicio) * r.beatMs;
    estado.ajustes.latenciaMic = Math.max(0, Math.min(220, latencia + desfase * 0.15));
    clearTimeout(estado.guardarLatencia);
    estado.guardarLatencia = setTimeout(() => guardarAjustes(estado.ajustes), 2000);
  }

  const e = r.eventos[mejor];
  if (esAcierto(j.leccion, midi, e.midi)) {
    e.estado = distancia <= Math.min(PERFECTO_MS, r.tolerancia * 0.5) ? 'perfecto' : 'bien';
    estadoBloque(mejor, e.estado);
    marcarTecla(midi, 'acierto');
    animarMascota('feliz');
    if (e.estado === 'perfecto') chispas($(`#progreso-juego .bloque[data-i="${mejor}"]`));
    globo(e.estado === 'perfecto' ? '¡Justo a tiempo!' : azar(FRASES_ACIERTO));
  } else {
    e.estado = 'fallo';
    j.errores++;
    estadoBloque(mejor, 'fallo');
    marcarTecla(midi, 'error');
    animarMascota('animo');
    globo(`Era ${nombreNota(e.midi)}`);
  }
}

// Modo pedal en canciones y notas sueltas: el detector de una nota se confunde con lo que sigue
// sonando, así que se usa la comprobación por golpe (la nota pedida acaba de sonar).
const TIPOS_PEDAL = ['cancion', 'aleatorio', 'buscar'];
// pedal: el ajuste de ⚙️, o una lección que se toca con pedal (opción "pedal: true").
const conPedal = (j) => !!(estado.ajustes.pedal || j?.leccion?.pedal);
const usaPedal = (j, origen) => conPedal(j) && origen === 'mic' && !j?.minijuego && TIPOS_PEDAL.includes(j?.leccion.tipo);

estado.detector.onNota = (midi, frecuencia, origen, instante, fuerza) => {
  if (origen === 'mic') estado.ultimaNotaTexto = `${nombreConOctava(midi)}${estado.detector.escuchando ? '' : ' (no escuchaba)'}`;
  if (usaPedal(estado.juego, origen)) return;
  alRecibirNota(midi, frecuencia, origen, instante, fuerza);
};

let comprobandoPedal = false;
async function ataqueConPedal(j, instante) {
  if (comprobandoPedal || !j.esperando) return;
  comprobandoPedal = true;
  const antes = estado.detector.bufAntes; // la copia de antes de ESTE golpe
  const indice = j.indice;
  const objetivo = j.objetivos[indice];
  // Se espera un poco más: si la vigilancia oye la nota, ya habrá avanzado.
  await esperar(Math.max(0, instante + 450 - performance.now()));
  const l = j.leccion;
  const r = estado.juego === j && j.esperando && j.indice === indice && estado.detector.escuchando
    ? estado.detector.verificarAcorde([objetivo], { cualquierOctava: !l.registro && !l.octavaEstricta, pedal: true, antes })
    : null;
  comprobandoPedal = false;
  if (!r) return;
  if (r.ok) {
    if (j.esperando && j.indice === indice) alRecibirNota(objetivo, 0, 'mic', instante);
    return;
  }
  // Con pedal no se puede saber con seguridad qué tecla fue: se da una pista, sin contar error.
  j.erroresNota++;
  sacudir(objetivoVisible());
  globo(`Busca ${nombreNota(objetivo)}`);
  if (j.erroresNota >= 3) iluminarObjetivo(objetivo);
  if (!estado.detector.vigilancia) vigilarConPedal(j);
}

// Ataque (empezó a sonar algo): lo usan las lecciones de acordes para comprobar las notas juntas.
estado.detector.onAtaque = (instante) => {
  const j = estado.juego;
  if (!j || estado.pausa || !$('#pantalla-juego').classList.contains('activa')) return;
  if (usaPedal(j, 'mic')) { ataqueConPedal(j, instante); return; }
  j.minijuego?.ataque?.(instante);
};

// ================= Guardián del audio =================
// En el iPad, el sonido puede quedar "interrumpido" (una llamada, Siri, otra app, la voz del
// sistema) y el micrófono puede cortarse. Si pasa, la app deja de oír sin avisar. Cada segundo se
// revisa y se repara; y cualquier toque en la pantalla también reactiva el sonido.
async function repararAudio() {
  if (!estado.ctx || document.hidden) return;
  if (estado.ctx.state !== 'running') {
    try { await estado.ctx.resume(); } catch { /* se reintenta en el próximo toque */ }
  }
  if (estado.micListo && !estado.ajustes.tecladoPantalla && estado.detector.necesitaReiniciar()) {
    try { await estado.detector.iniciar(estado.ctx); } catch { /* sin permiso: se reintenta */ }
  }
}
setInterval(repararAudio, 1000);
document.addEventListener('pointerdown', repararAudio, { capture: true });

// ================= Velocidad (lecciones con metrónomo) =================
function marcarVelocidad() {
  const v = String(estado.ajustes.velocidadRitmo || 1);
  document.querySelectorAll('#velocidad button').forEach((b) => b.classList.toggle('activa', b.dataset.v === v));
}
document.querySelectorAll('#velocidad button').forEach((b) => {
  b.addEventListener('click', () => {
    estado.ajustes.velocidadRitmo = Number(b.dataset.v);
    guardarAjustes(estado.ajustes);
    marcarVelocidad();
    // Si estaba sonando, vuelve a empezar con la nueva velocidad.
    const j = estado.juego;
    if (j?.ritmo?.corriendo) {
      detenerRitmo();
      globo(`${b.textContent}: toca 🔊 para empezar`);
    }
  });
});

// Fin de una nota (al soltar la tecla): lo usan las lecciones de picado, largo y ligado.
estado.detector.onFin = (midi, duracion, origen, instante, ligada) => {
  const j = estado.juego;
  if (!j || estado.pausa || !$('#pantalla-juego').classList.contains('activa')) return;
  j.minijuego?.fin?.(midi, duracion, origen, instante, ligada);
};

// Indicador de escucha: el aro de Ranita se pone verde y crece con el sonido del piano;
// mientras ella habla o suena algo, se pone gris (así el niño sabe que debe esperar).
let escuchabaAntes = null;
estado.detector.onNivel = (info) => {
  const { rms, umbral, frecuencia, claridad, midi, cents, escuchando } = info;
  const nivel = Math.min(1, rms / (umbral * 8));
  $('#medidor-nivel').style.width = `${Math.round(nivel * 100)}%`;
  const pantalla = $('#pantalla-juego');
  pantalla.style.setProperty('--nivel', nivel.toFixed(3));
  if (escuchando !== escuchabaAntes) {
    escuchabaAntes = escuchando;
    pantalla.classList.toggle('escuchando', escuchando);
    pantalla.classList.toggle('hablando', !escuchando);
    $('#oreja').classList.toggle('esperando', !escuchando);
    $('#oreja-icono').textContent = escuchando ? '👂' : '💬';
  }
  if (estado.ajustes.mostrarDetector) {
    $('#detector-texto').textContent = midi != null
      ? `Escucho: ${nombreConOctava(midi)} · ${frecuencia.toFixed(0)} Hz · ${cents >= 0 ? '+' : ''}${cents} cents · claridad ${claridad.toFixed(2)}`
      : `volumen ${rms.toFixed(3)} · umbral ${umbral.toFixed(3)} · afinación del piano ${info.desvio >= 0 ? '+' : ''}${info.desvio} cents`;
    if (estado.ultimaNotaTexto) $('#detector-texto').textContent += `  ‖  última: ${estado.ultimaNotaTexto}`;
  }
};

// ================= Botones del juego =================
function volverAlMapa() {
  estado.detector.dejarDeVigilar();
  usarBemoles(false);
  detenerRitmo();
  pararCancion();
  estado.juego?.minijuego?.detener();
  estado.juego = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  dibujarMapa();
  mostrar('pantalla-mapa');
}

// Un toque sin querer en 🏠 no debe borrar lo avanzado: se pregunta con dibujos grandes.
$('#btn-volver').addEventListener('click', () => {
  const j = estado.juego;
  const avanzado = j && (j.indice > 0 || j.ritmo?.corriendo || j.minijuego);
  if (!avanzado) { volverAlMapa(); return; }
  const dlg = $('#dialogo-salir');
  dlg.returnValue = '';
  estado.pausa = true;   // las moscas y el caracol esperan
  dlg.showModal();
  dlg.addEventListener('close', () => {
    estado.pausa = false;
    if (dlg.returnValue === 'salir') volverAlMapa();
  }, { once: true });
});

$('#btn-escuchar').addEventListener('click', async () => {
  const j = estado.juego;
  if (!j) return;
  if (j.minijuego) {
    j.minijuego.escuchar();
    return;
  }
  if (j.leccion.tipo === 'ritmo') {
    if (j.ritmo.corriendo) return;
    await correrRitmo(true);
    if (estado.juego !== j) return;
    await decir('¡Ahora tú!');
    if (estado.juego === j) correrRitmo(false);
    return;
  }
  const midi = j.objetivos[j.indice];
  if (midi != null) sonar(tocarNota, midi);
});

$('#btn-repetir').addEventListener('click', () => empezarLeccion(estado.juego.leccion.id));

// ================= Canción con acompañamiento =================
// Toca la melodía con bajo y acordes, iluminando cada nota. Un segundo toque la detiene.
const cancion = { nodos: [], esperas: [], boton: null };

function pararCancion() {
  const sonaba = !!cancion.boton;
  detenerTodo(cancion.nodos);
  cancion.esperas.forEach(clearTimeout);
  cancion.esperas = [];
  if (cancion.boton) cancion.boton.textContent = cancion.boton.dataset.texto;
  cancion.boton = null;
  document.querySelectorAll('.burbuja.suena').forEach((b) => b.classList.remove('suena'));
  if (sonaba) estado.detector.silenciarHasta(performance.now() + 200);
}

function escucharCancion(boton, leccion) {
  if (!estado.ctx) return;
  if (cancion.boton === boton) { pararCancion(); return; }
  pararCancion();
  const { ms, marcas } = programarCancion(estado.ctx, leccion, cancion.nodos, { acompanar: !leccion.sinAcompanamiento });
  estado.detector.silenciarHasta(performance.now() + ms + 250);
  boton.dataset.texto = boton.dataset.texto || boton.textContent;
  boton.textContent = '⏹ Parar';
  cancion.boton = boton;
  const burbujas = [...document.querySelectorAll('#progreso-juego .burbuja')];
  for (const m of marcas) {
    cancion.esperas.push(setTimeout(() => {
      burbujas.forEach((b, i) => b.classList.toggle('suena', i === m.indice));
      const nota = leccion.notas?.[m.indice];
      if (nota && $('#pantalla-juego').classList.contains('activa')) marcarTecla(notaAMidi(nota), 'objetivo', 350);
    }, m.ms));
  }
  cancion.esperas.push(setTimeout(pararCancion, ms));
}

$('#btn-cancion').addEventListener('click', () => {
  const j = estado.juego;
  if (j) escucharCancion($('#btn-cancion'), j.leccion);
});
$('#btn-orquesta').addEventListener('click', () => {
  const j = estado.juego;
  if (j) escucharCancion($('#btn-orquesta'), j.leccion);
});
$('#btn-mapa').addEventListener('click', volverAlMapa);

// ================= Ajustes =================
function umbralDesdeSensibilidad(s) {
  return 0.05 * Math.pow(0.7, s - 1); // 1 → 0.05 (poco sensible), 10 → 0.002 (muy sensible)
}

function aplicarAjustesDetector() {
  estado.detector.umbralRms = umbralDesdeSensibilidad(estado.ajustes.sensibilidad);
  if (!estado.ajustes.mostrarDetector) $('#detector-texto').textContent = '';
}

// Puerta para padres: hay que mantener presionado ⚙️ un segundo y medio.
// Un toque corto (un niño curioso) solo muestra un aviso.
const PUERTA_MS = 1500;
let temporizadorPuerta = null;
const botonAjustes = $('#btn-ajustes');
function soltarPuerta() {
  clearTimeout(temporizadorPuerta);
  temporizadorPuerta = null;
  botonAjustes.classList.remove('cargando');
}
botonAjustes.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  botonAjustes.classList.add('cargando');
  temporizadorPuerta = setTimeout(() => {
    soltarPuerta();
    abrirAjustes();
  }, PUERTA_MS);
});
botonAjustes.addEventListener('pointerup', () => {
  if (temporizadorPuerta) {
    const aviso = $('#ayuda-padres');
    aviso.classList.add('visible');
    setTimeout(() => aviso.classList.remove('visible'), 2200);
  }
  soltarPuerta();
});
botonAjustes.addEventListener('pointerleave', soltarPuerta);
botonAjustes.addEventListener('pointercancel', soltarPuerta);
botonAjustes.addEventListener('contextmenu', (e) => e.preventDefault());
botonAjustes.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') abrirAjustes(); });

function abrirAjustes() {
  const a = estado.ajustes;
  document.querySelectorAll('[name="aj-modo"]').forEach((r) => { r.checked = r.value === (a.modo || 'peques'); });
  $('#aj-voz').checked = a.voz;
  $('#aj-referencia').checked = a.notaReferencia;
  $('#aj-acompanar').checked = a.acompanarVivo;
  $('#aj-pedal').checked = a.pedal;
  $('#aj-teclado').checked = a.tecladoPantalla;
  $('#aj-detector').checked = a.mostrarDetector;
  $('#aj-desbloquear').checked = a.desbloquearTodo;
  $('#aj-sensibilidad').value = a.sensibilidad;
  $('#aj-sens-valor').textContent = a.sensibilidad;
  $('#dialogo-ajustes').showModal();
}

$('#aj-sensibilidad').addEventListener('input', (e) => {
  $('#aj-sens-valor').textContent = e.target.value;
});

$('#dialogo-ajustes').addEventListener('close', async () => {
  const a = estado.ajustes;
  a.modo = document.querySelector('[name="aj-modo"]:checked')?.value || a.modo;
  aplicarModo();
  a.voz = $('#aj-voz').checked;
  a.notaReferencia = $('#aj-referencia').checked;
  a.acompanarVivo = $('#aj-acompanar').checked;
  a.pedal = $('#aj-pedal').checked;
  a.tecladoPantalla = $('#aj-teclado').checked;
  a.mostrarDetector = $('#aj-detector').checked;
  a.desbloquearTodo = $('#aj-desbloquear').checked;
  a.sensibilidad = Number($('#aj-sensibilidad').value);
  guardarAjustes(a);
  aplicarAjustesDetector();
  if ($('#pantalla-mapa').classList.contains('activa')) dibujarMapa();

  // Si apagan el teclado de pantalla y el micrófono aún no está activo, se activa ahora.
  if (!a.tecladoPantalla && !estado.micListo && estado.ctx) {
    try {
      await estado.detector.iniciar(estado.ctx);
      estado.micListo = true;
    } catch {
      alert('No pude usar el micrófono. Revisa los permisos del navegador.');
    }
  }
});

$('#btn-borrar-progreso').addEventListener('click', () => {
  if (confirm('¿Borrar todas las estrellas y empezar de cero?')) {
    estado.progreso = { estrellas: {} };
    guardarProgreso(estado.progreso);
    dibujarMapa();
  }
});

// ================= Voz grabada de Ranita =================
voz.cargarIndice().then(actualizarBotonVoz);

function actualizarBotonVoz() {
  const n = voz.cuantasGrabadas();
  document.querySelectorAll('#voz-lista details').forEach((d, i) => {
    const g = voz.GRUPOS[i];
    const small = d.querySelector('summary small');
    if (g && small) small.textContent = `${g.frases.filter(voz.estaGrabada).length}/${g.frases.length}`;
  });
  $('#btn-voz').textContent = `🎙️ Grabar la voz de Ranita${n ? ` (${n} de ${voz.TOTAL_FRASES})` : ''}`;
  $('#voz-contador').textContent = `${n} de ${voz.TOTAL_FRASES} frases grabadas`;
}

const grabacion = { actual: null, fila: null };

async function microfonoParaGrabar() {
  if (estado.detector.stream && !estado.detector.necesitaReiniciar()) return estado.detector.stream;
  if (!estado.streamVoz || estado.streamVoz.getAudioTracks()[0]?.readyState === 'ended') {
    estado.streamVoz = await navigator.mediaDevices.getUserMedia({ audio: true });
  }
  return estado.streamVoz;
}

function dibujarListaVoz() {
  const lista = $('#voz-lista');
  lista.innerHTML = '';
  for (const grupo of voz.GRUPOS) {
    const det = document.createElement('details');
    const hechas = grupo.frases.filter(voz.estaGrabada).length;
    det.innerHTML = `<summary>${grupo.titulo} <small>${hechas}/${grupo.frases.length}</small></summary>`;
    for (const frase of grupo.frases) {
      const fila = document.createElement('div');
      fila.className = 'voz-fila';
      fila.classList.toggle('grabada', voz.estaGrabada(frase));
      fila.innerHTML = `
        <span class="voz-texto">${frase}</span>
        <button type="button" class="voz-grabar" aria-label="Grabar">●</button>
        <button type="button" class="voz-oir" aria-label="Escuchar">▶</button>
        <button type="button" class="voz-borrar" aria-label="Borrar">🗑</button>`;
      fila.querySelector('.voz-grabar').addEventListener('click', () => alternarGrabacion(frase, fila));
      fila.querySelector('.voz-oir').addEventListener('click', () => {
        if (voz.estaGrabada(frase)) voz.reproducir(estado.ctx, [frase], { aguda: $('#aj-voz-aguda').checked });
        else decirConSistema(frase);
      });
      fila.querySelector('.voz-borrar').addEventListener('click', async () => {
        await voz.borrar(frase).catch(() => {});
        fila.classList.remove('grabada');
        actualizarBotonVoz();
      });
      det.appendChild(fila);
    }
    lista.appendChild(det);
  }
}

// Para comparar: cómo suena la frase con la voz del iPad.
function decirConSistema(texto) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(texto);
  u.lang = vozElegida?.lang || 'es-MX';
  if (vozElegida) u.voice = vozElegida;
  u.pitch = 1.25;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

async function alternarGrabacion(frase, fila) {
  // Segundo toque: detener y guardar.
  if (grabacion.actual) {
    if (grabacion.fila !== fila) return;
    grabacion.actual.detener();
    return;
  }
  let stream;
  try {
    stream = await microfonoParaGrabar();
  } catch {
    alert('No pude usar el micrófono para grabar. Revisa el permiso del navegador.');
    return;
  }
  if (!window.MediaRecorder) {
    alert('Este navegador no permite grabar audio. Actualiza el iPad o prueba con Safari.');
    return;
  }
  estado.detector.silenciarHasta(Infinity);
  grabacion.actual = voz.grabar(stream);
  grabacion.fila = fila;
  fila.classList.add('grabando');
  fila.querySelector('.voz-grabar').textContent = '■';
  const blob = await grabacion.actual.listo;
  grabacion.actual = null;
  grabacion.fila = null;
  fila.classList.remove('grabando');
  fila.querySelector('.voz-grabar').textContent = '●';
  estado.detector.silenciarHasta(performance.now() + 300);
  if (blob.size < 500) return; // demasiado corta: se ignora
  try {
    await voz.guardar(frase, blob);
    fila.classList.add('grabada');
    actualizarBotonVoz();
    voz.reproducir(estado.ctx, [frase], { aguda: $('#aj-voz-aguda').checked }); // para que la escuche
  } catch {
    alert('No pude guardar la grabación (¿navegación privada?).');
  }
}

$('#btn-voz').addEventListener('click', () => {
  $('#aj-voz-aguda').checked = estado.ajustes.vozAguda;
  dibujarListaVoz();
  actualizarBotonVoz();
  $('#dialogo-voz').showModal();
});

$('#dialogo-voz').addEventListener('close', () => {
  grabacion.actual?.detener();
  estado.ajustes.vozAguda = $('#aj-voz-aguda').checked;
  guardarAjustes(estado.ajustes);
});

$('#btn-voz-borrar').addEventListener('click', async () => {
  if (!confirm('¿Borrar todas las grabaciones de la voz de Ranita?')) return;
  await voz.borrarTodo().catch(() => {});
  dibujarListaVoz();
  actualizarBotonVoz();
});

// Para pruebas automáticas: abrir con ?depurar deja el estado a la vista (no afecta el uso normal).
if (new URLSearchParams(location.search).has('depurar')) window.pianito = { estado };

// ================= PWA =================
// Botón "Instalar Pianito": en Android/Chrome abre la instalación del navegador;
// en iPad/iPhone (Safari no lo permite) muestra cómo hacerlo desde Compartir.
const yaInstalada = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const esIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let pedidoInstalar = null;
function mostrarBotonesInstalar() {
  const ver = !yaInstalada() && (esIOS || !!pedidoInstalar);
  document.querySelectorAll('[data-instalar]').forEach((b) => b.classList.toggle('oculto', !ver));
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalar = e; mostrarBotonesInstalar(); });
window.addEventListener('appinstalled', () => { pedidoInstalar = null; mostrarBotonesInstalar(); });
document.querySelectorAll('[data-instalar]').forEach((b) => b.addEventListener('click', async () => {
  if (pedidoInstalar) {
    pedidoInstalar.prompt();
    try { await pedidoInstalar.userChoice; } catch { /* nada */ }
    pedidoInstalar = null;
    mostrarBotonesInstalar();
    return;
  }
  $('#dialogo-ajustes').open && $('#dialogo-ajustes').close();
  // Chrome o Firefox en iPad: el menú existe, pero Safari es lo más seguro.
  $('#instalar-no-safari').classList.toggle('oculto', !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent));
  $('#dialogo-instalar').showModal();
}));
mostrarBotonesInstalar();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
