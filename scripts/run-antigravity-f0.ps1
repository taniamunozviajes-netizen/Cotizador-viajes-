# F0 Task for Antigravity (Gemini 3.8 Flash)
agy -p "Implementa src/middleware.ts y src/middleware.test.ts para la Fase F0 del cotizador de viajes.
Requerimientos:
1. src/middleware.ts debe interceptar solicitudes a /api/**.
2. Si la ruta es /api/health o similar o no es /api, permitir.
3. Verificar si el header x-api-key o Authorization: Bearer coincide con process.env.API_SECRET_KEY.
4. Si process.env.API_SECRET_KEY no esta seteada (vacia o undefined), permitir acceso en desarrollo.
5. Si process.env.API_SECRET_KEY esta seteada y la key falta o no coincide, retornar NextResponse.json({ error: 'Unauthorized' }, { status: 401 }).
6. Escribir tests unitarios en src/middleware.test.ts usando vitest, probando request sin auth (con y sin API_SECRET_KEY), con key invalida y con key valida.
7. Ejecutar npx vitest run src/middleware.test.ts para verificar que pasen al 100%." --dangerously-skip-permissions
