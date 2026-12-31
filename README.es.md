# ForgeECS City

ForgeECS City es una simulación interactiva 3D de transporte urbano creada con paquetes publicados de ForgeECS, PixiJS y PixiJS 3D. Un mapa determinista conecta viviendas, lugares de trabajo, parques, aceras, pasos peatonales, paradas de autobús y carreteras. Los residentes eligen entre caminar o viajar en autobús, esperan en colas FIFO, suben según la capacidad del vehículo y caminan hasta su destino al bajar.

El mapa procedural admite cuadrículas de manzanas de 4 × 4, 6 × 6 y 8 × 8. Incluye edificios residenciales y del centro, parques, una red de carreteras, pasos peatonales señalizados y una ruta circular de autobús. Los mapas con seed fusionan celdas vecinas para formar parques de 2 × 1 y 2 × 2 y eliminan sus carreteras de conexión y aristas peatonales. El número de parques por tamaño para manzanas de 1 × 1 / 2 × 1 / 2 × 2 es: 4 × 4 → 2 / 1 / 0, 6 × 6 → 4 / 2 / 1, 8 × 8 → 6 / 4 / 2. Los caminos y grupos de árboles del parque escalan con su superficie, y cada parque tiene dos bancos. Las aceras se conectan a través de uniones rectas de carreteras y esquinas exteriores cerradas en L, y solo se interrumpen en accesos reales a la carretera. Las farolas se sitúan más allá del borde de la acera y apuntan hacia la carretera, sin invadir paradas ni pasos. El preset del primer trayecto usa un mapa de 4 × 4, 4 paradas, 2 autobuses, 16 residentes y 15 coches. El preset de ciudad concurrida usa un mapa de 6 × 6, 6 paradas, 3 autobuses, 200 residentes y 50 coches. Los controles personalizados permiten elegir el tamaño del mapa, seed y número de residentes, autobuses, coches y paradas. Se admiten cuatro o seis paradas en cada tamaño de mapa.

Los coches usan cinco colores pastel deterministas. Los residentes tienen colores de ropa oscuros y estables, con una pequeña variación de anchura basada en la seed. Al inicio se distribuyen entre las aceras, colas, autobuses e interiores de edificios. Los residentes visitan su casa, el trabajo y los parques. Después de una pausa interior medida con el tiempo de simulación, vuelven por una entrada segura; quienes visitan parques permanecen visibles. Los peatones cercanos hacen desplazamientos laterales deterministas dentro del corredor de la acera cuando hay espacio y esperan cuando no hay una posición libre de colisiones. Las colas que exceden la capacidad siguen en la acera. El inspector permanece oculto hasta que se selecciona en la escena un residente, autobús, coche o parada. En las paradas muestra la cola y los autobuses en la plataforma o de camino, con sus rumbos actuales. Para las entidades en movimiento muestra la información de ruta disponible y dibuja en cian la ruta real de la entidad seleccionada. Debajo de la escena aparecen CityPulse y WorldInfo. WorldInfo distingue el número de entidades ECS activas del total de mallas 3D y las mallas visibles, y muestra recuentos de segmentos de carretera, nodos del grafo peatonal, manzanas físicas y paradas. No muestra estimaciones de draw calls ni triángulos. Los FPS de la escena se miden con el reloj de pared y siguen mostrándose cuando la simulación está pausada.

Las entidades ECS no corresponden una a una con las mallas de render. Una casa es una entidad ECS, mientras que su prefab, propiedad del renderer, puede contener mallas independientes para paredes, tejado y ventanas. Los segmentos de la superficie de la carretera son entidades ECS visuales. El resto de la geometría de los prefabs y los detalles de los modelos siguen siendo propiedad del renderer, por lo que WorldInfo muestra recuentos distintos de entidades y mallas.

Las intersecciones no tienen semáforos. Coches y autobuses tienen prioridad por la derecha, los giros a la izquierda ceden el paso al tráfico que viene de frente y los vehículos ceden ante peatones en los pasos. Antes de cruzar, los peatones miran durante 0,9 segundos de simulación. Cada vehículo comprueba su carril real y trayectoria de giro respecto al paso de cebra concreto, lo que permite que siga circulando tráfico no relacionado. La entrada también requiere espacio en el carril de salida seleccionado para coches y autobuses. Si no hay progreso de ruta durante 30 segundos de simulación, una ventana de prioridad de emergencia libera la espera obsoleta; un residente que espera el autobús puede continuar a pie. La ocupación activa de los pasos y la distancia física de seguimiento siguen siendo obligatorias.



## Controles

- Pausa o reanuda la simulación, avanza un paso fijo o reinicia el preset actual.
- Elige una velocidad de simulación de 0,25×, 1×, 2× o 4×.
- Arrastra para orbitar, arrastra con Shift para desplazar y usa el gesto de pinza o la rueda para acercar o alejar. El desplazamiento mueve la cámara y su objetivo juntos en el plano de pantalla, sin cambiar los ángulos de órbita.
- Usa **Fit city** para encuadrar todo el mapa o **Street view** para una composición a nivel de calle.
- Haz clic en un residente, autobús, coche o parada para inspeccionarlo. Cierra el inspector o reinicia para quitar la selección. Las tarjetas de parada muestran el número de personas que esperan.

## Desarrollo

Se requiere Node.js 24 o posterior y pnpm.

```sh
pnpm install
pnpm dev
```

Comprobaciones de calidad:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Las builds de producción aisladas verifican sus base paths y recursos locales:

```sh
pnpm build:primary  # /demos/city/ -> dist-primary/
pnpm build:pages    # /forge-ecs-city/ -> dist-pages/
```

El workflow de CI ejecuta las comprobaciones y sube un artefacto de Pages sin desplegarlo. Otro workflow de GitHub Pages genera `dist-pages` y lo publica al hacer push a `main` o al iniciarlo manualmente desde `main`.

Para la imagen Nginx estática self-hosted y la red Docker `web` existente, consulta [deploy/README.md](deploy/README.md). El `Dockerfile` raíz empaqueta el artefacto `dist-primary/` para `/demos/city/`, y `compose.yml` no expone un puerto del host.

Los perfiles de CPU y los resultados de optimización están documentados en [mediciones de rendimiento (en ruso)](docs/PERFORMANCE.ru.md).

## Tecnologías y arquitectura ECS

- [ForgeECS Core](https://www.npmjs.com/package/@forge-ecs/core) proporciona el mundo ECS y el ciclo de vida de las features.
- [Movement](https://www.npmjs.com/package/@forge-ecs/movement) y [Path Following](https://www.npmjs.com/package/@forge-ecs/path-following) proporcionan componentes de movimiento compartidos y avance por las rutas. City conserva sus políticas de rutas, cruces, pasos y transporte.
- [Spatial](https://www.npmjs.com/package/@forge-ecs/spatial), [Crowd](https://www.npmjs.com/package/@forge-ecs/crowd) y [Utility AI](https://www.npmjs.com/package/@forge-ecs/utility-ai) proporcionan consultas de vecindad, separación local y decisiones de viaje.
- [PixiJS](https://pixijs.com/) y el puente publicado [`@forge-ecs/pixi-3d`](https://www.npmjs.com/package/@forge-ecs/pixi-3d) presentan las entidades ECS de City. Los modelos y la lógica de presentación específica de la ciudad siguen dentro de City.
- [`@forge-ecs/devtools`](https://www.npmjs.com/package/@forge-ecs/devtools) y [`@forge-ecs/devtools-pixi`](https://www.npmjs.com/package/@forge-ecs/devtools-pixi) se conectan al mundo real y activo de City, también en la demo pública integrada. El historial de eventos, el historial de estados y el profiling de sistemas se activan por separado.

El código se organiza por feature bajo `src/features/`. Mapa, generación, movimiento, peatones, tráfico, transporte, presentación y DevTools tienen límites propios. `src/simulation/city-simulation.ts` es una fachada pequeña, `src/simulation/runtime/create-city-runtime.ts` ensambla el mundo real y `src/simulation/projections/city-render-projections.ts` gestiona las lecturas de render y picking. Consulta el [resumen de arquitectura City](docs/CITY_ARCHITECTURE.md) para ver el mapa de módulos y el contrato de lectura de frames.

El navegador solicita un frame disperso sin registros de render por entidad. La llamada `readFrame()` sin argumentos conserva esos registros para consumidores headless. El generador del mapa fijo sigue siendo un archivo grande dentro de la feature City Map y la feature de presentación también sigue siendo grande. Esta descripción refleja los límites actuales del código y no afirma que cada archivo sea pequeño ni que todo el worktree esté limpio.
## Licencia

MIT. Autor: VitProg. Consulta [LICENSE](LICENSE).
