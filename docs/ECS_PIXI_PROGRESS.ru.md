# ECS/Pixi — ход реализации

Дата: 2026-12-31. Ветка обеих репозиториев: codex/ecs-pixi-refactor.

[Задачи](ECS_PIXI_TASKS.ru.md) · [Архитектура](ECS_PIXI_PLAN.ru.md)

## Актуально

Текущий checkpoint находится в разделе [результатов City](#текущий-checkpoint-city): shared movement обслуживает Position/PreviousPosition, а shared line sampling используется только для автомобильных поворотов. Dynamic и static ECS views, staged spawn и оставшиеся renderer-owned roads/props/windows описаны там же. Разделы ниже фиксируют более ранние этапы и не должны восприниматься как текущий список оставшихся работ.

## Исходная точка

- City: 0724627 — последний commit документации перед реализацией; опубликованная реализация: 5122659.
- Библиотека: 866f28c из origin/main. Локальная ветка main отставала; новая ветка основана на актуальной удалённой main, без изменений ветки devtools.
- Зависимости City: core 0.5.0, spatial 0.1.0, utility-ai 0.2.0, pixi.js 8.24.0, @pixi/3d 0.2.1.
- Симуляция: 30 фиксированных шагов в секунду, отдельная кадровая интерполяция.
- Поведение сохраняем: смешанный старт жителей, правосторонние полосы, плавные повороты, уступание конкретному конфликту, FIFO и вместимость, высадка до посадки, стоянка автобуса 1.25 секунды симуляции, восстановление после 30 секунд без прогресса.
- Сценарии сравнения: маленький город; seed 23 / 200 жителей / 3 автобуса / 50 машин / 6 остановок / 6×6; seed 23 / 500 жителей / 2 автобуса / 15 машин / 4 остановки / 8×8.
- CPU-исходные замеры уже записаны в PERFORMANCE.ru.md: 0.96 секунды создания и 21.87 мс на тик для большого сценария. Это прежние Node-замеры, не новый FPS и не GPU-профиль.

## Владение данными

| Владелец     | Авторитетные данные                                      | Производные данные                                    |
| ------------ | -------------------------------------------------------- | ----------------------------------------------------- |
| Movement     | Position/PreviousPosition; затем общие Rotation/Velocity | Интерполяция                                          |
| City map     | Узлы/кварталы/входы и статические графы                  | Словари по ключам и подготовленные маршруты           |
| Pedestrians  | ResidentData, ResidentTag и оценки выбора транспорта     | Пространственный индекс и позиции личного ожидания    |
| Traffic      | CarData и общие правила транспорта                       | Подготовленные пути, конфликты и дистанции стоп-линий |
| Transit      | BusData, WaitingAt, OnBus                                | Индексы очередей и кольцо остановок                   |
| Presentation | Пока текущий renderer; далее PixiView в ECS              | Общая геометрия, материалы и batch                    |

Таблицы сущностей внутри текущего контекста считаются индексами ссылок, а не отдельной копией игрового состояния. Их необходимость пересматриваем при переносе систем.

## Контракты первой итерации

- Общая логическая плоскость — XY; Position и PreviousPosition содержат x/y. Положение земли в Pixi 3D отображается на XZ адаптером.
- Числовые определения shared movement используют F32, как текущий City. Rotation/PreviousRotation хранят angle в радианах логической плоскости; старое renderer-specific rotationY переносится явным адаптером.
- Velocity хранит x/y в единицах за секунду. FreeMovementTag явно включает свободный исполнитель. Path-исполнитель не ставит этот тег.
- История позы, применение движения и ориентация являются отдельными системами. Полные фичи подключают типы; приложение со своим pipeline может подключить отдельные системы.
- Spatial updateMany обновляет поднабор, не удаляя пропущенных. queryRadiusInto даёт точные совпадения, queryCandidatesInto — кандидатов ячеек; caller-owned буферы перезаписываются.
- PixiView хранит прямую ссылку на модель. Удаление компонента освобождает экземпляр через onDelete, не уничтожая общую текстуру/геометрию. Состояние GPU в snapshot не переносится.
- Фичи создаются функционально. Отдельных миров/DI scopes за каждой фичей нет. Изменяемые контексты принадлежат конкретному миру.

## Порядок текущего City pipeline

Utility AI остаётся на приоритете -100. Вместо одного updateSimulation регистрируются отдельные системы:

| Порядок | Операция                                                        |
| ------- | --------------------------------------------------------------- |
| 0       | Начало тика, очистка производных временных путей                |
| 10      | Watchdog продвижения и ожиданий                                 |
| 20      | Сохранение предыдущих позиций                                   |
| 30      | Движение жителей                                                |
| 40      | Занятость переходов                                             |
| 50      | Арбитраж перекрёстков                                           |
| 60      | Движение автобусов                                              |
| 70      | Привязка пассажиров к автобусам, сброс транспортного path cache |
| 80      | Движение автомобилей                                            |
| 90      | Высадка и посадка на остановках                                 |
| 100     | Обновление индекса жителей                                      |

Временные решения арбитража принадлежат конкретному runtime. Порядок и момент синхронизации сохранены относительно исходного кода. Вынос тел алгоритмов и регистрации в доменные фичи — следующие шаги; один факт разнесения компонентов не означает завершённый ARCH-03 или REF-03.

## Первая итерация

| Область                 | Статус                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ветки City и библиотеки | Созданы отдельно от main и devtools                                                                                                                                             |
| BASE-01/02/03/05        | Исходная точка, сценарии и владельцы зафиксированы                                                                                                                              |
| ARCH-01/02              | Согласованы контракты; подключение общего movement в City ещё впереди                                                                                                           |
| Компоненты City         | Определения вынесены по доменным папкам; без изменения полей                                                                                                                    |
| Системы City            | Разделён последовательный pipeline; 22/22 существующих тестов, typecheck, lint и production build прошли                                                                        |
| Movement                | Первый пакет готов: F32, колонки, feature/отдельные системы, opt-in free movement; 4 теста, типы consumer, lint и пример прошли                                                 |
| Spatial                 | Расширение реализовано; 17 тестов, typecheck и пример прошли; updateMany не зависит от this                                                                                     |
| Pixi 2D                 | Первый ECS-мост готов: прямые ссылки, render/update системы, cleanup/rollback; 5 тестов, типы, lint и headless-пример прошли. Picking, snapshot и браузерный пример ещё впереди |
| Прод и npm              | В этой итерации публикации нет                                                                                                                                                  |

## Что трогали в последней сессии

2026-12-30: начата реализация в отдельных ветках, вынесены определения City и разделён pipeline; параллельно готовятся movement, spatial и Pixi 2D.

Файлы City: src/features/**, src/simulation/city-simulation.ts, docs/ECS_PIXI_PROGRESS.ru.md, docs/ECS_PIXI_TASKS.ru.md. Пакеты библиотеки: packages/movement/**, packages/spatial/**, packages/pixi/** и workspace lockfile.

## Уточнение границ репозиториев

Уточнено пользователем: фабрики объектов демо остаются локальными префабами City. packages/pixi и packages/pixi-3d являются универсальными ECS-мостами и остаются в ForgeECS. Отдельный pixi-procedural не публикуем и не подключаем как зависимость.

## Проверенный результат City

Первый перенос проверен существующей suite city-simulation: 22/22 теста прошли. Typecheck, ESLint, diff-check и production build успешны. Опубликованная версия и main не изменены; работа находится только в codex/ecs-pixi-refactor.

## Ближайшая следующая итерация

1. Path-following на общих movement-компонентах и crowd на spatial.
2. Продолжение Pixi: picking, consumer-контракт и браузерный 2D-пример, затем 3D-адаптер.
3. Перенос статичных моделей City через ECS и локальные фабрики префабов.
4. Реальное подключение новых пакетов к City после стабилизации API; текущий City пока использует опубликованные прежние зависимости.

Первая итерация проверена: 22 теста City и 26 тестов общих пакетов прошли. Отдельно прошли сборки, типы, lint и runnable примеры. Эти проверки не заменяют будущую браузерную проверку Pixi 3D.

## Вторая итерация

| Область                  | Фактический результат                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Path following           | Новый пакет: прямые/круговые дуги, immutable geometry, длина, пауза, лимит шага, arrival once. 8 тестов, типы consumer и пример прошли                                                      |
| Crowd                    | Новый пакет поверх movement/spatial: body data в ECS, bounded resolution, swept-проверки, устойчивые места ожидания. 7 тестов, типы consumer и пример прошли                                |
| Spatial version          | Подготовлена 0.2.0: crowd явно требует новую версию с reusable query API, а не опубликованную 0.1.0                                                                                         |
| Pixi 2D                  | Picking передаёт точный GID через событие ECS; consumer-типы и браузерный пример добавлены. 9 lifecycle-тестов и Vite browser build прошли; интерактивная проверка браузера не подтверждена |
| Документация             | Добавлены страницы movement, path-following, crowd и pixi на RU/EN/ES, ссылки в разделе дополнительных пакетов                                                                              |
| City                     | Типы регистрируются доменными фичами, мир инициализируется перед созданием ECS-сущностей. История позиции/поворота перенесена в системы фич; 22 регрессионных теста прошли                  |
| Следующая работа агентов | Декомпозиция City по scope, отдельный 3D-мост и независимые фабрики моделей                                                                                                                 |

Текущий City ещё не использует новый crowd и path executor: это отдельный перенос, который должен сохранить его правила и поведение. Пакеты не опубликованы в npm; main и production не обновлялись.

## Независимая модельная библиотека

Создан отдельный репозиторий [VitProg/pixi-procedural](https://github.com/VitProg/pixi-procedural). Основная ветка пока содержит только README, MIT и ignore; реализация идёт в codex/ecs-pixi-refactor. Рабочее имя и npm-имя можно уточнить до публикации. Внутри нет зависимости от ForgeECS. Ресурсы и фабрики моделей разрабатываются отдельным агентом.

## Декомпозиция City по областям

- Конфигурация и нормализация вынесены в src/app/config.ts.
- Контракты runtime — в src/features/contracts/context.ts, travel Utility AI — в pedestrians/travel-utility-domain.ts.
- Регистрацией систем владеют отдельные фабрики lifecycle, pedestrians, traffic и transit. Movement и city-map регистрируют свои определения отдельно.
- История позиции и ориентации находится в системах соответствующих фич. Системы получают контекст конкретного мира через createSystem, без изменяемого модульного singleton.
- Порядок приоритетов сохранён; до создания ECS-сущностей выполняются регистрация и инициализация пустого мира. Раскладка карты пока вычисляется синхронно раньше этого шага; GEN ещё не выполнен.
- После изменений агентом пройдена полная suite: 30 файлов, 192 теста; typecheck и ESLint прошли. Root дополнительно собрал production.

Крупные тела движения и арбитража пока остаются типизированными callbacks из city-simulation.ts. Следующий перенос должен отделить их политики и зависимости, а не создавать циклические импорты. Полный ARCH-03 и CITY-15 пока не отмечаем выполненными.

## Завершённые новые пакеты и проверки установки

- Подготовлены movement, path-following, crowd, Pixi2D и отдельный Pixi3D bridge; spatial готовится как0.2.0.
- Общие numeric-компоненты и PathFollowing получили stable IDs. Path codec сохраняет логические секции и прогресс, проверяет входные данные и восстанавливает prepared geometry при load. Runtime-ссылки Pixi и batch leases не сериализуются.
- Представления2D/3D безопасно копируются как пустые runtime refs и пересоздаются из фабрики; batch копии требуют отдельную lease. Новое поколение lease защищено от старого владельца.
- Установка всех npm-архивов в чистый consumer прошла: runtime и публичные TypeScript exports проверены. Это проверка архивов, а не публикация в npm.
- Примеры2D/3D собраны Vite; документация на RU/EN/ES собрана VitePress. Исправлены шесть старых Markdown fences примеров состояния.
- У Pixi3D остаётся открытым generic picking→ECS API: выбор показан только в конкретном браузерном примере.
- Независимая модельная библиотека содержит7 factories, window descriptors, ownership cleanup и gallery. Отдельная ветка опубликована: https://github.com/VitProg/pixi-procedural/tree/codex/ecs-pixi-refactor. CI этой репы прошёл.

## GEN: карта и граф порциями

createFixedCityMapGenerator действительно останавливается внутри построения узлов, рёбер, переходов, остановок и связей кварталов. Синхронный createFixedCityMap вычитывает тот же generator для headless-вызовов.

Фича CityMapGenerationFeature хранит контроллер в world-owned resource, продвигается в render-фазе, поддерживает отмену/перезапуск и однократное получение результата. Default:4096 операций и мягкий2ms бюджет между yield-точками. Сравнение seeded baseline и chunk limits прошло для4/6/8;22 generation/map теста и typecheck прошли.

Локальная диагностическая выборка:2767/5544/9294 операций для размеров4/6/8;5/7/7 advances в одном запуске Vitest. Это не гарантия времени кадра. Подготовка небольших park regions и финальная сортировка остаются синхронными и ограничены размером карты.

В основное приложение эта фича ещё не подключена. ECS-сущности, Pixi-модели, прогресс в UI и Apply/Reset по-прежнему требуют следующей интеграционной итерации. Не выдаём готовность генератора карты за завершённый GEN целиком.

## Следующий большой шаг

Подключить общие пакеты и Pixi3D к City, перенести статичные и динамические модели в ECS-компоненты, затем связать map generation с порционным созданием сущностей и графики. Крупные политики движения всё ещё необходимо вынести из city-simulation.ts. Никаких изменений main, production или npm в этой ветке не выполнялось.

## Текущая параллельная итерация

Продолжаем тремя агентами Luna medium в ветке codex/ecs-pixi-refactor:

- Traffic/transit: вынос крупных тел алгоритмов из city-simulation.ts в доменные политики и системы с контекстом конкретного мира.
- Generation: подключение продолжаемого map generator к браузерному запуску, Apply/Reset, отмене и отображению прогресса. Порционное создание ECS-сущностей и графики пока отдельная задача.
- Pixi3D: reusable picking API с точным GID и lifecycle cleanup, примерами и публичными типами.

Подтверждён зелёный CI City на 55e9f84 и ForgeECS на 1adb689. До завершения интеграции не повышаем текущие 54/109 выполненных задач. Решение о фабриках пересмотрено: они переносятся в локальные префабы City. Main, npm и production не обновляем в этой итерации.

## Исправление границ моделей по решению пользователя

Фабрики объектов являются оформлением City, а не самостоятельной универсальной библиотекой. Агент переносит полезный код в локальные префабы City и согласует подключение с агентом presentation. Отдельный pixi-procedural не публикуем, зависимостью City не делаем; существующий репозиторий пока не удаляем. Предыдущие записи об отдельной модельной библиотеке отражают отменённое направление. Задачи MODEL-01 и MODEL-06 открыты заново для фактического переноса и подключения. Старые 54/109 больше не используем как актуальную оценку без пересчёта.

## Отложенная 3D-механика

Текущие movement и crowd описывают движение и разведение в плоскости XY. В будущей очереди отдельно рассмотрим объёмные movement-3d/crowd-3d с XYZ, quaternion pose, bounding spheres и 3D neighbor index; названия пока рабочие. Это не включает наземных агентов на navmesh, уровнях или склонах, для них требуется отдельный контракт.

## Checkpoint City — 2026-12-31

B3 car executor использует общий `advancePath`, а `PathFollowing.distance` служит источником прогресса автомобиля. Targeted car regression и проверки B3 прошли.

`@forge-ecs/devtools` 0.1.1 установлен из registry. Типизированный helper каталогизирует зарегистрированные City типы, отношения, PathArrival event и системы. Main подключает только завершённый runtime, наблюдает reset, оставляет активный мир при отмене сборки и освобождает bridge на pagehide/HMR. Capture остаётся opt-in.

Закреплённый Corepack pnpm 12.31.0 обновил registry lockfile, `--frozen-lockfile` подтвердил его воспроизводимость. Typecheck, lifecycle regression, targeted ESLint и Prettier прошли. Сборку и полную suite не запускали.

## Текущий checkpoint City

Shared movement владеет `Position`/`PreviousPosition` и `Rotation`/`PreviousRotation` машин и автобусов с общей history system; общий line sampling используется только на автомобильных поворотах, остальное движение и маршруты остаются City-owned.
Динамические сущности и статические house/tree/office volumes, shelters, фонари, parks, crosswalk stripes, road junction fills, ground и entrance details имеют ECS owners и локальные prefab roots через `CityPresentationView`; missing static owners ограничены текущим лимитом 32 roots за render pass. Ground имеет отдельный map-level ECS owner, outer sidewalk corners входят в существующие road-node junction prefabs, а access paths/park markers — в существующие entrance-node owners. `renderMap` удалён целиком.

B4: автобусы используют `preparePath`, `followPath` и `advancePath` из опубликованного `@forge-ecs/path-following`. Ограничения на перекрёстках, crosswalk, движение за лидером и автобусный маршрут сохранены; `BusData.edgeProgress` обновляется из общего path distance. Логика dwell на остановках и обработка пассажиров остались без изменений. Scoped typecheck прошёл. Поведенческие тесты после этого шага не запускались.

B5: пешеходы используют опубликованный `@forge-ecs/crowd` поверх общего spatial index. Удалён локальный hash и resolver, сохранены seeded body size, плотность, очередь, коридоры, боковое смещение и 30-секундный watchdog. Resolver обновляется инкрементально, поэтому история выбранной стороны не сбрасывается каждый тик. Scoped pedestrian regression 5/5, ESLint, Prettier и frozen registry lockfile прошли. Первый typecheck выявил недостающие `appliedBodyColor` в параллельном presentation diff; исправление вошло в `ff29807`. После исправления typecheck отдельно не запускался, затем B6 combined typecheck прошёл.

Файлы B5: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `src/features/contracts/context.ts`, `src/features/pedestrians/pedestrians-feature.ts`, `src/simulation/city-simulation.ts`, `src/simulation/pedestrian-crowd.ts`, `src/simulation/pedestrian-crowd.test.ts`, `docs/ECS_PIXI_PROGRESS.ru.md`.

B6 slice: per-edge asphalt и обе sidewalk полосы теперь представлены `CityRoadSurfaceVisual` ECS-сущностями. Layout повторяет текущие unique road segments, trim расстояния, положение, длину, ширину, высоту и yaw; внешние sidewalk corners и junction fills остались как раньше. Presentation использует City road-surface prefab, а renderer удаляет ровно старые per-edge asphalt/left/right walkway roots. Изначально поверхности создавались синхронно при первом presentation pass; следующий static readiness slice ниже перенёс их в общий лимит 32 roots/pass вместе с остальными static owners. Полная suite, build и browser inspection тогда не запускались.

Файлы B6 slice: `src/features/city-map/components/road-surface-visual.ts`, `src/features/city-map/road-surface-layout.ts`, `src/features/city-map/road-surface-layout.test.ts`, `src/features/city-map/city-map-feature.ts`, `src/render/prefabs/road-surfaces.ts`, `src/render/prefabs/index.ts`, `src/simulation/city-simulation.ts`, `src/features/presentation/city-presentation-feature.ts`, `src/features/presentation/components/city-presentation-view.ts`, `src/render/createCityRenderer.ts`, `docs/ECS_PIXI_PROGRESS.ru.md`.

B6 centerline: жёлтая осевая разметка теперь создаётся как child mesh внутри уже существующего ECS-owned asphalt road-surface prefab. Длина, цвет, высота, толщина, ширина и ориентация сохранены, дополнительных ECS entities на сегмент или разметку нет. Renderer больше не создаёт отдельные centerline roots. Commit `3fb5354`; scoped checks прошли.

B6 windows: дома и office volumes теперь включают прежнее число и расположение окон в своих local prefab roots. `createBuildingWindows` собирает окна по фасаду в один `BatchedMesh3D` на здание; отдельных ECS entities для окон нет. Renderer больше не собирает единый внешний window batch. Проверка layout windows 2/2, scoped ESLint/Prettier и own-file `git diff --check` прошли. Typecheck ожидает completion/install общего `@forge-ecs/pixi-3d` bridge B7, так как новый manifest package попадает под `minimumReleaseAge`; установка/исключение не обходились. Browser inspection и full suite не выполнялись.

Файлы B6 windows: `src/render/prefabs/building-windows.ts`, `src/render/prefabs/building-windows.test.ts`, `src/render/prefabs/house.ts`, `src/render/prefabs/office.ts`, `src/render/createCityRenderer.ts`, `docs/ECS_PIXI_PROGRESS.ru.md`.

B6 park slice: каждый видимый park block теперь получает одну ECS visual entity в центре квартала. Её локальный prefab владеет газоном, внутренними дорожками и парами mesh скамеек. Размеры и layout берутся из прежнего `createParkLayout`, отдельные tree entities сохранены. Renderer больше не создаёт дублирующие lawn/path/bench meshes; entrance/access paths и entrance markers оставлены. Park roots входят в общий static root budget 32 за render pass. Targeted layout test прошёл 1/1, а combined B7/B6 typecheck, Prettier и `git diff --check` прошли.

B7 source slice: City dynamic actor presentation использует общий Pixi 3D bridge, а park prefab подключён к той же City presentation feature. Публичный model root lifecycle остаётся привязан к ECS entity. Пользователь разрешил exact `minimumReleaseAge` exception для `@forge-ecs/pixi-3d@0.1.0`. Corepack pnpm 12.31.0 обновил lockfile, frozen-lock проверка и общий typecheck прошли. B7 вместе с park slice сохранён в commit `05fa834de055acb8f3f8854b01486cf7966ab6bf`; full suite и build не запускались.

Файлы B6 park: `src/features/city-map/components/park-visual.ts`, `src/features/city-map/park-visual-layout.ts`, `src/features/city-map/park-visual-layout.test.ts`, `src/features/city-map/city-map-feature.ts`, `src/render/prefabs/park.ts`, `src/render/prefabs/index.ts`, `src/simulation/city-simulation.ts`, `src/features/presentation/city-presentation-feature.ts`, `src/features/presentation/components/city-presentation-view.ts`, `src/render/createCityRenderer.ts`, `docs/ECS_PIXI_PROGRESS.ru.md`.

B6 crosswalk: каждому существующему `CrosswalkRecord` соответствует одна ECS visual entity с prefab root, содержащим все zebra stripe meshes. Отдельных entities для полос нет; исходный count, spacing, ширина, высота, толщина, direction и stripe rotation сохранены. Создание root учитывает лимит 32 static roots за render pass. Layout/prefab geometry tests 2/2 и ECS entity-count regression 1/1 прошли; typecheck и diff-check прошли.

B6 ground/corners: одна map-level `CityGroundVisual` entity владеет padded ground plane, а outer sidewalk corner bevel meshes встроены в junction prefab существующего road-node entity через scalar corner direction. Положение, размер, цвет, высота, arc samples и размеры corner segments совпадают с прежним renderer layout. Ground создаётся первым под static budget, отдельные entities для corner segments не добавлены. Renderer-owned ground и outer-corner loops удалены; junction fill loop был удалён в предыдущем slice. Geometry/layout suite 12/12, live entity-count regression 1/1, typecheck и diff-check прошли.

B6 entrance slice: существующие entrance-node entities теперь владеют сгруппированными access path и block path child meshes, а park entrance marker входит в тот же prefab только для park entrance. Геометрия использует прежний walk neighbor, entrance и block center, размеры/высоты/повороты и park-only condition. Дополнительных entities на paths/markers нет. Последние geometry loops удалены, `renderMap` и его map-mesh cache/helpers удалены целиком; camera bounds/map tracking остались в renderer. Entrance layout/prefab tests 2/2 и entity-count regression 1/1 прошли; typecheck и diff-check прошли.

## Аудит остатка City после B3/B4/B5 и DevTools

Закрыто: общий path executor обслуживает автомобили и автобусы; локальный пешеходный hash заменён общим crowd/spatial; City DevTools подключён к живому миру с reset/dispose lifecycle и opt-in capture. Core, movement, path-following, spatial, crowd, Pixi3D и DevTools используются как npm dependencies. B6 остаётся частичным: per-edge surfaces, centerlines, buildings/windows, parks, crosswalk stripes, ground, road-junction fills и outer sidewalk corners ECS-owned. B8 продолжается, B9 и финальная актуализация D1–D6 открыты.

Static scene owners включают `CityStaticVisual` для домов, офисных объёмов с окнами, деревьев и фонарей; `CityStopVisual` использует stop node entity; `CityRoadSurfaceVisual` описывает asphalt, centerline и обе sidewalk полосы; `CityParkVisual` владеет park prefab; `CityCrosswalkVisual` группирует все stripe meshes на существующий map record; `CityRoadJunctionVisual` использует road-node entity для junction fill и outer-corner meshes; `CityGroundVisual` владеет padded ground; `CityEntranceVisual` использует существующий entrance-node entity для обеих path meshes и optional park marker. `renderMap` больше нет, поэтому его legacy geometry остаток закрыт. Stop shelter, platform и selection outline принадлежат одному prefab существующего stop node entity. Frame-based stop hit testing и передача selection/occupancy inspector остаются в renderer/simulation как интерактивный контракт, без дублирующей stop geometry. Отдельно остаются общий static lifecycle/time-slice audit, B8/B9 и D1–D6.

Общий `@forge-ecs/pixi-3d` установлен из registry и подключён к City через B7. Кадровая копия остаётся: `CitySimulation.readFrame()` собирает динамические `RenderEntityRecord[]` для renderer, а `src/main.ts` передаёт `CityRenderFrame` в renderer и UI. Cache переиспользует snapshot на том же tick/selection, но не убирает per-tick record copies. B8 остаётся открытым после узкого `selectedDebug` cleanup.

B8 readFrame slice: `createSelectedDebug` теперь читает выбранную ECS entity напрямую и больше не ищет её копию в только что собранном `RenderEntityRecord[]`. Frame shape, interpolation, picking и UI сохранены. Targeted bus-selected regression сравнивает status/target/reason с renderer record и проверяет стартовую route point; typecheck и diff-check прошли. Per-tick массив динамических renderer records остаётся, этот slice убрал только зависимость selected debug от него.

B8 runtime frame slice: runtime `main.ts` запрашивает `readFrame({ includeEntityRecords: false })`; no-argument API для headless consumers оставляет прежние записи. Pointer tap получает interpolated visible actor poses напрямую из ECS через `readPickableActors(alpha)` и прежний `pickEntityAtScreen`, без изменения gesture/radius policy. Inspector использует selected projection, stop headings/counts — stop projections; эти consumers больше не читают N dynamic records. Runtime больше не создаёт record + две pose копии для каждого actor на каждом tick. Targeted parity test сопоставляет sparse frame и tap poses, typecheck/scoped lint/Prettier/diff-check прошли.

B6 centerline slice: жёлтая осевая разметка теперь создаётся как child mesh внутри уже существующего ECS-owned asphalt road-surface prefab. Длина, цвет, высота, толщина, ширина и ориентация сохранены, дополнительных ECS entities на сегмент или разметку нет. Renderer больше не создаёт отдельные centerline roots. Scoped typecheck, ESLint, Prettier, diff-check и road-markings regression 2/2 прошли.

`renderMap` удалён после переноса всех его геометрических категорий. Stop shelter/platform prefab и его selected-platform outline принадлежат существующему ECS stop view, без второй stop entity. Конечный legacy-rendering остаток ограничен интерактивной отрисовкой/обработкой: динамические actor interpolation и per-frame frame records, camera/input/picking (в том числе поиск stop по `frame.stops`), selected path overlay и UI/inspector. Static geometry для карты, дорог, зданий, парков, переходов, остановок и entrances больше не создаётся renderer-owned путями. Static roots создания теперь порционируются общим лимитом 32 за pass, а readiness относится к конкретному generation ID. Кандидат строится в скрытом scene root; активная сцена и DevTools world lease переключаются только при `pendingRoots = 0`. Cancel/reset/dispose очищают staged roots. B8/B9 и A5/D1–D6 остаются открытыми.

B8 shared picking slice: City обновлён на registry `@forge-ecs/pixi-3d@0.2.0` и `@forge-ecs/pixi@0.2.0`; Corepack pnpm 12.31 создал lockfile с точными freshness exceptions для этих версий, frozen install прошёл. Actor и все static owner roots создаются через общий Pixi3D bridge, выбор возвращается по точному `EntityGID` и затем резолвится в том же ECS World. Frame-based screen picker, stop projection и локальный `entity-picking` код удалены. API tap threshold 5 CSS px сохранён; renderer input gate дополнительно пропускает только одиночный обычный left tap, сохраняя right/Shift pan и pinch. Background clear использует заранее подготовленный prefab настоящего `CityGroundVisual` owner, передаваемый ему при создании ECS view. Selection events читаются в render phase, поэтому выбор остаётся активным при паузе симуляции. Статические kinds поддерживают общий inspector fallback с типом, ECS ID и перечнем фактических компонентов; actor/stop inspector остаются прежними. Проверка типов и focused readiness regression прошли. `BatchedMesh3D` slots не имеют индивидуального hit target, поэтому окна и лавки выбираются только если луч также попадает в обычную геометрию их prefab owner.

Static readiness slice: статические ECS owners, включая road surfaces, проходят общий лимит 32 prefab roots за render pass. Общий прогресс считает фактическое число owners при инициализации мира и двигает ready count при создании каждого grouped root. Новая сцена остаётся скрытой до нуля pending roots; старый renderer, simulation и DevTools world сохраняются при staging. UI generation panel показывает число готовых/ожидающих roots. Regression проверяет лимит, `reset` на новый World, cancellation и dispose. Targeted typecheck, ESLint, Prettier и diff-check прошли.

## Подключение опубликованного movement

Movement 0.1.0 опубликован в npm и установлен в City через registry. Все импорты Position/PreviousPosition используют общий пакет, локальные определения удалены. Существующий порядок history system сохранён. Registry lockfile не содержит file/link-зависимостей; проверка типов и адресная проверка детерминированности прошли. Spatial 0.2.0 также опубликован, но City пока остаётся на 0.1.0 до отдельного шага интеграции.

## Декомпозиция City simulation — текущая работа

Работа ведётся в отдельном worktree `C:/dev/my/forge-ecs-city-simulation-modules`, ветка `codex/city-simulation-modules`, база `87ea0d3`; общая checkout-ветка не переключалась. Фазовые счётчики находятся в `features/generation/city-build-progress.ts`, карта создаёт map-node и static owner entities через `features/city-map/setup/city-map-runtime-entities.ts`. Traffic/transit вызывают собственные ECS systems через typed policies, проекции и tap-time actor reads вынесены в `simulation/projections/city-render-projections.ts`, clearance policies — в `features/traffic/policies/city-traffic-clearance.ts`. Pedestrian movement/watchdog/index, recovery, travel choice, walking routes, crowd и resident initialization находятся в `features/pedestrians`. Bus route geometry и deterministic RNG также перемещены из coordinator в transit/generation feature modules. Новый общий typecheck и targeted runtime regression ещё не запускались.

На текущем интеграционном checkpoint `src/simulation/city-simulation.ts` занимает 236 строк; создание мира и feature wiring находится в `src/simulation/runtime/create-city-runtime.ts` (311 строк). Resident, bus/rider и car spawn проходят через отдельные generator factories в `features/pedestrians/setup`, `features/transit/setup` и `features/traffic/setup`, с сохранением generation phases и seeded RNG порядка. Traffic policy и crosswalk geometry перемещены из `simulation` в Traffic feature, wait watchdog — в Simulation feature. Map generator переехал в `features/city-map/setup/fixed-city-map.ts` как relocation без декомпозиции своего 1008-строчного алгоритма. Typecheck прошёл; 8 выбранных suites дали 70/70 passing tests; targeted Prettier check и `git diff --check` прошли. Full suite и production build не запускались. Следовательно, старый coordinator стал тонким, но B9 нельзя объявлять завершённым до дальнейшего архитектурного аудита; крупные файлы presentation (1231 строка), projection (588 строк) и map generator требуют отдельной оценки/следующих bounded изменений. Следующий обязательный этап после проверки и актуализации City-документации — [модульный аудит Core](https://github.com/VitProg/forge-ecs/blob/main/docs/CORE_MODULARIZATION_PLAN.ru.md).
