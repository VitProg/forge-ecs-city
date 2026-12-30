# Headless simulation

## Владелец данных

Для каждого экземпляра создаётся отдельный мир `@forge-ecs/core`. Позиции жителей и транспорта хранятся в numeric components. Этапы поездки, маршрутный прогресс, порядок очереди и отношения пассажиров хранятся в ECS. Renderer получает read-only snapshots и не меняет модель.

## Fixed-step API

`createCitySimulation(config)` создаёт карту с четырьмя или шестью остановками, по `stopCount`. Default — шесть. Карта содержит сетку 4×4 блоков, 25 дорожных junctions, pedestrian graph и outer road grid. Четыре-stop preset использует угловые станции центрального кольца, шестой-stop preset добавляет две промежуточные остановки на южной и северной сторонах. `advance(realDeltaSeconds, timeScale)` копит масштабированное время и выполняет обновления с частотой 30 Hz, не более 240 шагов за вызов. Накопленный backlog ограничен. `step()` выполняет ровно один тик. `reset(partialConfig)` освобождает текущий мир и создаёт новый. `readFrame()` возвращает `map`, `alpha`, предыдущую и текущую позу сущностей, а также агрегированную статистику. `dispose()` освобождает AI, spatial index и ECS-мир.

У каждой остановки `nodeId` и `position` указывают на дорожный junction и ось автобусного маршрута. `platformNodeId` и `platformPosition` указывают на отдельную curbside-платформу в pedestrian graph. Ожидание и высадка происходят у платформы. Тротуары соединены между блоковыми входами, углами перекрёстков и платформами, переходы через улицу представлены отдельными crossing nodes.

Default seed равен `1`, population — 16 жителей, fleet — 2 автобуса и 15 машин, автобусная скорость — 24 world units/s, пешеходная — 1.5 units/s, стоянка — 0.5 s, вместимость — 8 мест. `advance` поддерживает дробное время, в том числе скорость 0.25×. Значение `timeScale: 0` ставит накопление на паузу.

## Цикл поездки

Блоки распределены между housing, work и park. `@forge-ecs/utility-ai` выбирает Walk или Bus по полной оценке времени, включая подход, ожидание, поездку и выход. `@forge-ecs/spatial` хранит per-world hash index жителей; локальная плотность участвует в оценке времени ходьбы.

Пешеходы находят кратчайший путь по walk graph, кэшируемый в simulation context. После прибытия житель начинает следующую поездку домой, на работу или в парк. На остановке система сначала высаживает пассажиров, затем сажает ожидающих по FIFO с ограничением вместимости. У жителя бывает максимум одна связь `WaitingAt` или `OnBus`. История boarding, alighting и завершённых transit trips доступна в render records и метриках.

Автобусы и машины движутся по directed road graph с seeded route turns и safe following gap. Junctions не используют светофоры: конфликтующие пути арбитрируются по преимуществу справа, машинам с конфликтующим маршрутом выдаются reservations до полного выхода с junction, а поворачивающий налево транспорт уступает встречному прямо. Автобусы и машины также уступают пешеходам, ожидающим безопасный интервал на crossing. Unreachable pedestrian target получает явную стадию `unreachable`.

## Проверки

`src/simulation/city-simulation.test.ts` проверяет детерминизм seed, выбор walk/bus, capacity, FIFO, отсутствие двойных passenger relations, completed trips и reset. Transit regression требует от одного жителя пройти очередь, boarding, alighting и дойти до destination. Из корня проекта запускаются `pnpm test`, `pnpm exec tsc --noEmit` и `pnpm run lint`.
