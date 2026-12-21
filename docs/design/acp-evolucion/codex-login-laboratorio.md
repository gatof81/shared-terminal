# Probar Codex con tu plan ChatGPT Plus: login de laboratorio

Tarea #999. Este es el procedimiento para que conectes **tu** cuenta de ChatGPT a una copia de Codex
de laboratorio, para una sola prueba, y para desconectarla después. Lo hacés vos en una terminal; los
agentes nunca ven tu usuario, tu contraseña, el enlace ni el código. Nada de esto pasa por el chat.

## Antes de empezar

- **Activá el login por código de dispositivo** en tu cuenta de ChatGPT, en los ajustes de seguridad
  de tu cuenta personal. OpenAI lo marca como función en beta; sin eso, el paso 2 falla.
- Si tenés **créditos** comprados en ChatGPT: OpenAI dice que los pedidos que lo permiten pueden
  usarlos automáticamente cuando se acaba el cupo del plan. Si no querés que eso pase, revisalo antes.

## Qué va a consumir

- Unos **16 mensajes** de Codex con el modelo más chico del plan (`gpt-6-luna`) y razonamiento bajo:
  los 12 casos de la prueba, algunos de dos mensajes. Calculá uno o dos más, porque uno de los casos
  puede hacer que Codex retome la tarea por su cuenta.
- Según la página de OpenAI, Plus da entre 350 y 3.000 mensajes locales cada 5 horas con ese modelo, y
  puede tener además un límite semanal que no publican. La prueba usaría menos del 5 % de una ventana
  de 5 horas (estimado, no medido).
- Dura unos 10 minutos. No tiene costo aparte del plan.

## Paso a paso

1. En Shared Terminal, abrí una **terminal en la sesión de @developer**. Tiene que ser esa sesión: el
   laboratorio está en su contenedor.
2. Escribí:

   ```sh
   /home/developer/workspace/.st/ctx/acp-sonda/experiments/acp-compat/codex-lab.sh login
   ```

   La primera vez instala Codex en el laboratorio, lo que tarda unos segundos. Después te muestra un
   **enlace** (`https://auth.openai.com/codex/device`) y un **código de un solo uso**, que vence en
   15 minutos.
3. Abrí el enlace en **tu** navegador, entrá a ChatGPT si te lo pide y escribí el código.
4. Al volver a la terminal tiene que decir que el login se hizo con ChatGPT. Cerrá la terminal.
5. Avisá en la conversación «evolución de ACP» solo esto: **«login de Codex listo»**. Sin capturas,
   sin el código y sin nada de lo que mostró la terminal.

## Dónde queda tu login

- En un solo archivo, `/tmp/st-tmp/acp-sonda/codex-home/.codex/auth.json`, en texto plano y con
  permisos solo para el usuario del contenedor. OpenAI pide tratarlo como una contraseña.
- **Ese archivo lo puede leer el agente @developer**: es quien corre la sonda en ese contenedor y el
  usuario del contenedor es el suyo. Lo usan solo Codex (para tus turnos) y la revisión automática
  de la evidencia, que lo lee para buscarlo y nunca muestra su contenido. No se copia a ningún lado.
- **No** va al repositorio, a un respaldo, a un mensaje ni a un compartido. **No** lo usa ningún
  agente de los proyectos ni el Codex que pudiera instalarse en `/opt/st-acp`. Está en `/tmp` del
  contenedor: si el contenedor se recrea, desaparece.
- La sonda lo usa solo para los 12 casos. Antes de publicar cualquier evidencia, una revisión
  automática busca en los informes todo lo que contiene ese archivo: tokens, tu identificador de
  cuenta y tu correo. Si aparece, se borra antes de compartir.

## Cómo se retira

1. Apenas termina la prueba, @developer corre:

   ```sh
   /home/developer/workspace/.st/ctx/acp-sonda/experiments/acp-compat/codex-lab.sh logout
   ```

   Eso cierra la sesión de Codex y borra todo el directorio del laboratorio. Te lo confirma en la
   conversación. Lo podés correr vos también, en la misma terminal y en cualquier momento.
2. Si querés asegurarte del lado de OpenAI, en los ajustes de seguridad de ChatGPT cerrá las sesiones
   de los otros dispositivos. No verifiqué si `codex logout` también revoca el token en los
   servidores de OpenAI: su documentación dice que «borra las credenciales», no que las revoque.

## Qué se prueba con tu cuenta

Los 12 casos de [`sondas-runtimes.md`](./sondas-runtimes.md#lo-que-falta-evaluar-con-credencial):
herramientas, permisos, memoria entre sesiones, tareas de fondo, fin de un mensaje, preguntas a la
persona, cancelación, recuperación tras una caída, entorno para `st`, instrucciones, skills y tokens.
Los mensajes son de prueba, en un directorio vacío, sin repositorio ni datos del proyecto.

Para que sepas: OpenAI recomienda claves de API para automatización y describe el login de ChatGPT en
automatización como un uso avanzado para automatización privada de confianza. Esta es una prueba única
y privada, en tu propio laboratorio.
