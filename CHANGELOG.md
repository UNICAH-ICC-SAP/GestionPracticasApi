# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [1.9.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.14...v1.9.0) (2026-12-16)


### Features

* **academic-calendar:** expose effective weekly classes [INC-04] ([44ebad8](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/44ebad835b7d5fb19adeb14fc8a9daa81328593c))
* **academic-documents:** integrate versioned teaching reports ([81e0b26](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/81e0b262ab135c72fee3e0a3bbbd9952ec1598da))
* adicion de configuraciones para modelos de archivos ([a7297c1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/a7297c1c4ec1eb32a589e0d03a73945d66a6e836))
* adicion modelo, controlado y rutas para gestion de archivos, configuracion de gcp y token ([53e336f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/53e336fb9f1d1fe181b4097b7bf45cf781077efa))
* **carga:** fix columna ([bac9d87](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/bac9d871294416aa7b9b64c64de50ab446465922))
* **carga:** fix comportamiento carga docente ([f45b2d7](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/f45b2d763318dadfd56fbbd6949eda3812bef4cc))
* **carga:** funcionalidad para crear carga doceente a partir de pdf ([e38a76e](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/e38a76e20917d63c9f7673f6bc9763273feb6795))
* **dashboard:** `GP-FUN-005` expose practice indicators ([26ed68f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/26ed68f79afdddccbead061c90825ad73d79ec81))
* **dashboard:** agrega informes estadísticos por perfil ([a72e7c4](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/a72e7c4d291430023bb29dd853ae40b602b1ec7a))
* documentacion estudiante y mejoras en control de routas por roles y permisos ([0d96e7d](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/0d96e7d08a74738129739f2370d3912e06db95c2))
* **documentacion:** `GP-FUN-002` add academic document workflow ([46256a2](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/46256a209f18fd09aebac5cb7d2189f5c71c4e3f))
* implemenacion de mejoras para cargas academicas y horarios ([115aa6d](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/115aa6d3d1f77303e32393e2ee065d06bae32ccd))
* implementacion de flujo de ternas y disponibilidad de horario ([ad3354c](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/ad3354c8d6093040f3cc7d1d35930fd02e0a444f))
* mejoras en procesos ([7ee325f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/7ee325fe590ea2d2d5164963117c967741b7760b))
* mejoras en rutas y controladores ([5abd6a1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5abd6a18209fe3ff20084401d9190ba52f8ae059))
* mejoras en rutas y controladores de ternas ([5bf9e54](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5bf9e54b6d639442de315f6bbe7d4986dd405ece))
* **pagos:** `GP-FUN-003` add defense payment reporting ([10d032c](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/10d032c978b9e8cd91be0e2e9ba76bc1e195dc95))
* **periodos:** permite editar las fechas de los períodos ([3863541](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/3863541d2e7e65b2784847f7f41902678828a164))
* **practicas:** `GP-FUN-005/R01` integrate academic workflow ([02c6694](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/02c6694046fde5171d106036647d4ece6124ccb5))
* **practicas:** `GP-FUN-005` add lifecycle and defense rules ([e11e3fa](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/e11e3fafeb8b592bc59cf8017cd3637eb65cc84b))


### Bug Fixes

* **academic-assignments:** preserve exact section and catalog contracts ([4e2829d](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/4e2829da418d05d675f945c699757d1141998d53))
* **academic-import:** preserve assignment ranges [INC-01] ([d7a7c33](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/d7a7c33cd5b502f464f04d2b7f67d55f31dea8a3))
* **academic-observations:** restore authorized comments [INC-02] ([2f88fd1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/2f88fd14634c8cbee8ab0405316a2da832e39f9e))
* **academic-recovery:** consolidate assignment fragments [INC-03] ([4d413db](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/4d413db1ff76529580f869cec6097524ca983fcf))
* **asignaciones:** `GP-FUN-003/R01` unify schedules and validation ([21c2331](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/21c2331fadcc021b1382cda94c7651e09c6d5bd2))
* **auth:** permite ingresar nuevamente tras vencer la sesión ([5d96889](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5d968893356ac8753fb6de877ed41189e70bb117))
* cambios y mejoras ([d6b7f02](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/d6b7f0252db839aaf408791199b2c3ccb9503a23))
* correcciones para onrender ([271811c](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/271811c276c7dfd4ebddead4ddf723663e689c7e))
* deploy ([c370a8f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/c370a8f074fac0c95d96e05943eeea87b6a82bb4))
* **docentes:** corrige altas, correos y edición de docentes ([cc954b1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/cc954b1436b4e33c6477a19d97387b3db5204348))
* errores en consultas ([8451193](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/8451193084478ebc2a913bd86780c71ccfb1a1d6))
* **monografia:** protege aprobaciones y registra turnos de revisión ([034fa6e](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/034fa6e9993fa31b94b235e27b67624b0bab1330))
* permissions ([7ff6f4f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/7ff6f4fcc808541d3a1ec014c6f430d96b648ae9))

## [1.8.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.7.0...v1.8.0) (2026-05-10)


### Features

* mejoras en rutas y controladores de ternas ([56e9f09](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/56e9f09f2253c1ae09487061a3202be10071a980))

## [1.7.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.6.0...v1.7.0) (2026-05-10)


### Features

* mejoras en rutas y controladores ([8b348bf](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/8b348bfba2f5332dc6bf1d4a14043ae3d224a403))

## [1.6.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.5.0...v1.6.0) (2026-05-06)


### Features

* adicion de configuraciones para modelos de archivos ([82cbf56](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/82cbf565a7a1c0ec9c461b16692248a01f9566eb))
* adicion modelo, controlado y rutas para gestion de archivos, configuracion de gcp y token ([1d32645](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/1d3264530dd43c3d9f7bdb5c4508178edb1ddc3d))
* eliminacion de archivos innecesarios ([1416e7a](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/1416e7a00f894901426fda3c19a3a4f095dad51d))

## [1.5.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.14...v1.5.0) (2026-04-28)


### Features

* documentacion estudiante y mejoras en control de routas por roles y permisos ([8d1be90](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/8d1be90d9299d8388d0e5b836f906455093c692b))


### Bug Fixes

* deploy ([963978e](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/963978e3c8cfa727d471649bff54a19076136e21))

### [1.4.14](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.13...v1.4.14) (2025-10-04)


### Bug Fixes

* cambios en propiedad coordina a rol ([4a35baa](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/4a35baac1c53d1e1027b9aeb353cf589f2544596))

### [1.4.13](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.12...v1.4.13) (2025-10-02)


### Bug Fixes

* envio de correo test live ([33a23b5](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/33a23b5a1dea4a2d41a5149091e0782c4b784c69))

### [1.4.12](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.11...v1.4.12) (2025-10-02)


### Bug Fixes

* envio de correo ([#47](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/47)) ([1299e02](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/1299e0239541ff579690db932ba0258f6f3ddb28))

### [1.4.11](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.10...v1.4.11) (2025-01-13)


### Bug Fixes

* mejoras varias y creacion de accion-plantilla ([#46](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/46)) ([5865596](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5865596686d4df18738c58185542e58d624fef20))

### [1.4.10](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.9...v1.4.10) (2025-01-11)


### Bug Fixes

* cors ([#45](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/45)) ([e8635bb](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/e8635bbae4c29f4ac526ed934a91a9823ffffdcc))

### [1.4.9](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.8...v1.4.9) (2025-01-11)


### Bug Fixes

* cambios en el controlador de envio de correo ([#44](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/44)) ([c40431f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/c40431f9809746e306ae14c67993e067819387a4))

### [1.4.8](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.7...v1.4.8) (2025-01-10)


### Bug Fixes

* vulnerabilidad archivo .env ([ff0359f](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/ff0359ffc55825463ca5cd02cf442daffa19ec1c))

### [1.4.7](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.6...v1.4.7) (2025-01-10)


### Bug Fixes

* envio de correo ([#43](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/43)) ([cae25a6](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/cae25a644aa5138e8e64e0bef12a0c0201880a65))

### [1.4.6](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.5...v1.4.6) (2025-01-06)


### Bug Fixes

* deploy ([#41](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/41)) ([876f520](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/876f520b2dd00b5cf570fcd7a2031ff628c473d3))

### [1.4.5](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.3...v1.4.5) (2025-01-01)

### [1.4.4](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.3...v1.4.4) (2025-01-01)

### [1.4.3](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.2...v1.4.3) (2025-01-01)

### [1.4.2](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.1...v1.4.2) (2025-01-01)

### [1.4.1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.4.0...v1.4.1) (2024-12-31)


### Bug Fixes

* cambios en controladores de correo y secciones ([#37](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/37)) ([6acfc6c](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/6acfc6c4e2834d15cba7ca4a188c38cb4e517368))

## [1.4.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.3.0...v1.4.0) (2024-12-22)


### Features

* se realizo una funcion para obtener las clases por docente ([#35](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/35)) ([304cf62](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/304cf6235a52a153d5ac10f18f3644b5713f52e3))


### Bug Fixes

* double white space ([5dd80df](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5dd80df61d9d791ba81adea5946b26bf7f62a54e))

## [1.3.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.2.0...v1.3.0) (2024-12-14)


### Features

* eliminando package-lock.json y actualizando archivos ([#34](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/34)) ([ed77d02](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/ed77d02c583a2ae4fc65832e08183ae9a03bccdc))


### Bug Fixes

* se modificó el endpoint de get para ver las secciones ([#30](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/30)) ([5fd3d37](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/5fd3d37da9acf33ab61d2b44fc864f6d396c7ac8))
* Se realizaron cambios en el en la función insert, se automatizo la creacion de id's ([#33](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/33)) ([9d18097](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/9d180976f1c23d9f77d873d8442312f11c68ba71))

## [1.2.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.1.4...v1.2.0) (2024-12-13)


### Features

* Creación de controlador y ruta de periodo ([#24](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/24)) ([a0a8fd0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/a0a8fd09744b3acab15c528f00d49ca799282d11))
* se agregó el controller para insertar, actualizar y eliminar secciones ([#25](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/25)) ([7443570](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/74435706dc1aa9faa2de2c5f9ec9ae47297cec2e))


### Bug Fixes

* Actualizacion del controlador del alumno, creacion de estado Alumno en el alumnoModel y actualizacion en el controlador detalleTerna ([#22](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/22)) ([938fe59](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/938fe5903d519f5b9f535b29c233d3e0bdc6f97d))

### [1.1.4](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.1.3...v1.1.4) (2024-12-12)

### [1.1.3](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.1.2...v1.1.3) (2024-12-01)


### Bug Fixes

* Alumno controler incluir facultad y creacion de relacion de modelos ([#17](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/17)) ([7057d89](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/7057d892b11ecb792dff615866b34808f47d4a89))

### [1.1.2](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.1.1...v1.1.2) (2024-11-26)


### Bug Fixes

* modificación de nombres modelos pensum ([#16](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/16)) ([ed83bee](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/ed83bee1e66987bf951b3c2aeb654c69ac4e305b))

### [1.1.1](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.1.0...v1.1.1) (2024-11-25)

## [1.1.0](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/compare/v1.0.1...v1.1.0) (2024-11-21)


### Features

* se agregó el endpoint para cambiar contraseña ([#14](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/issues/14)) ([8ec81c5](https://github.com/UNICAH-ICC-SAP/GestionPracticasApi/commit/8ec81c5c1dbc73a4fcd6ddc13f528a041a7767f9))

### 1.0.1 (2024-11-16)
