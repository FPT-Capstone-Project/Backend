const swaggerJSDoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'Capstone Backend API',
      version: '1.0.0',
      description: 'Authentication and user API using JWT.',
    },
    servers: [
      {
        url: process.env.SERVER_URL || '/',
        description: 'API server',
      },
    ],
    tags: [
      { name: 'Health', description: 'Server health check' },
      { name: 'Authentication', description: 'Register, login and current user' },
      { name: 'Auth OTP', description: 'Email OTP registration and password flows' },
      { name: 'Users', description: 'Authenticated user resources' },
      { name: 'Mushroom Types', description: 'CRUD for mushroom types catalog' },
      { name: 'Mushroom Conditions', description: 'CRUD for mushroom growth conditions per mushroom type' },
      { name: 'Rental Packages', description: 'CRUD for rental packages' },
      { name: 'Cultivation Rooms', description: 'Manage cultivation rooms' },
      { name: 'Cultivation Trays', description: 'Manage cultivation trays' },
      { name: 'Orders', description: 'Customer cultivation orders for packages, mushroom types, and tray quantities' },
      { name: 'Shipments', description: 'View order shipments and update shipment status' },
      { name: 'Webhooks', description: 'Server-to-server callbacks from external services' },
      { name: 'Cultivation Sessions', description: 'WF-03: assign floor and trays, monitor growth, then confirm harvest readiness separately' },
      { name: 'Cultivation Audit', description: 'Supporting tray inspections, images, incidents, and immutable growth history; not required lifecycle steps' },
      { name: 'Environment History', description: 'Stored 10-minute cultivation temperature and humidity averages' },
      { name: 'Harvests', description: 'WF-04 harvest lifecycle, actual yield, and order history' },
      { name: 'Harvest Requests', description: 'WF-04 customer receiving method, pickup schedule, and handover completion' },
      { name: 'Farm Spawn Workflow', description: 'Farm spawn handling and customer cultivation tracking' },
      { name: 'Disease Management', description: 'WF-06 issue diagnosis, expert consultations, treatments, media, and customer timelines' },
      { name: 'Payments', description: 'PayOS checkout payments for customer orders' },
      { name: 'Notifications', description: 'Customer notifications linked to cultivation sessions' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        HarvestPhoto: {
          type: 'object',
          required: ['url', 'public_id', 'resource_type', 'uploaded_at'],
          properties: {
            url: { type: 'string', format: 'uri' },
            public_id: { type: 'string' },
            resource_type: { type: 'string', enum: ['image'] },
            uploaded_at: { type: 'string', format: 'date-time' },
          },
        },
        HarvestRecord: {
          type: 'object',
          required: ['harvest_id', 'images'],
          properties: {
            harvest_id: { type: 'integer' },
            session_id: { type: 'integer', nullable: true },
            status: { type: 'string' },
            total_weight_kg: { type: 'string', nullable: true },
            usable_weight_kg: { type: 'string', nullable: true },
            rejected_weight_kg: { type: 'string', nullable: true },
            notes: { type: 'string', nullable: true },
            images: { type: 'array', items: { $ref: '#/components/schemas/HarvestPhoto' } },
          },
        },
        HarvestResponse: {
          type: 'object',
          properties: {
            message: { type: 'string' },
            data: { $ref: '#/components/schemas/HarvestRecord' },
          },
        },
        HarvestDetailResponse: {
          type: 'object',
          properties: { data: { $ref: '#/components/schemas/HarvestRecord' } },
        },
        HarvestListResponse: {
          type: 'object',
          properties: {
            data: { type: 'array', items: { $ref: '#/components/schemas/HarvestRecord' } },
            total: { type: 'integer' },
          },
        },
        OrderHarvestHistoryResponse: {
          type: 'object',
          properties: {
            data: {
              type: 'object',
              properties: {
                order_id: { type: 'integer' },
                order_code: { type: 'string' },
                harvests: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      session_id: { type: 'integer' },
                      mushroom_type: {
                        type: 'object',
                        properties: { id: { type: 'integer' }, name: { type: 'string' } },
                      },
                      harvest: {
                        type: 'object',
                        nullable: true,
                        required: ['harvest_id', 'images'],
                        properties: {
                          harvest_id: { type: 'integer' },
                          status: { type: 'string' },
                          total_weight_kg: { type: 'string', nullable: true },
                          usable_weight_kg: { type: 'string', nullable: true },
                          rejected_weight_kg: { type: 'string', nullable: true },
                          images: { type: 'array', items: { $ref: '#/components/schemas/HarvestPhoto' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        RegisterRequest: {
          type: 'object',
          required: ['email', 'password', 'fullName'],
          properties: {
            email: { type: 'string', format: 'email', example: 'user@example.com' },
            password: { type: 'string', minLength: 8, example: 'password123' },
            fullName: { type: 'string', example: 'Nguyen Van A' },
            name: { type: 'string', description: 'Alias for fullName' },
            roleId: {
              type: 'integer',
              minimum: 1,
              example: 3,
              description: 'Optional; role IDs: 1 = Admin, 2 = Farm Operator, 3 = Customer. Without roleId, Customer (3) is assigned.',
            },
            phone: { type: 'string', example: '0900000000' },
            address: { type: 'string', example: 'Ho Chi Minh City' },
          },
        },
        LoginRequest: {
          type: 'object',
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email', example: 'user@example.com' },
            password: { type: 'string', example: 'password123' },
          },
        },
        User: {
          type: 'object',
          properties: {
            user_id: { type: 'integer', example: 1 },
            role_id: { type: 'integer', example: 2 },
            email: { type: 'string', format: 'email', example: 'user@example.com' },
            full_name: { type: 'string', example: 'Nguyen Van A' },
            phone: { type: 'string', nullable: true, example: '0900000000' },
            address: { type: 'string', nullable: true, example: 'Ho Chi Minh City' },
            delivery_address_details: {
              type: 'object', nullable: true,
              allOf: [{ $ref: '#/components/schemas/GhnAddressInput' }],
              properties: {
                provinceName: { type: 'string', example: 'Hồ Chí Minh' },
                wardName: { type: 'string', example: 'Phường Long Bình' },
                fullAddress: { type: 'string', example: '15 Đường ABC, Phường Long Bình, Hồ Chí Minh' },
              },
            },
            status: { type: 'string', example: 'ACTIVE' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        Notification: {
          type: 'object',
          properties: {
            notification_id: { type: 'integer', example: 10 },
            notification_type: { type: 'string', example: 'CULTIVATION_STARTED' },
            title: { type: 'string', example: 'Cultivation update' },
            message: { type: 'string', example: 'Your cultivation session has started.' },
            is_read: { type: 'boolean', example: false },
            created_at: { type: 'string', format: 'date-time' },
            read_at: { type: 'string', format: 'date-time', nullable: true },
            reference_type: { type: 'string', nullable: true, example: 'CULTIVATION_SESSION' },
            reference_id: { type: 'integer', nullable: true, example: 12 },
          },
        },
        SentCultivationNotification: {
          type: 'object',
          properties: {
            notification_id: { type: 'integer', example: 10 },
            user_id: { type: 'integer', example: 3 },
            reference_type: { type: 'string', example: 'CULTIVATION_SESSION' },
            reference_id: { type: 'integer', example: 12 },
            notification_type: { type: 'string', enum: ['OPERATOR_MESSAGE', 'MUSHROOM_DISEASE', 'DEVICE_ISSUE'] },
            title: { type: 'string', example: 'Cultivation update' },
            message: { type: 'string', example: 'Your cultivation session has started.' },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateCultivationNotificationRequest: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 1000, example: 'Your cultivation session is ready for the next stage.' },
            title: { type: 'string', minLength: 1, maxLength: 100, default: 'Thông báo từ SmartMush Farm' },
            type: { type: 'string', enum: ['OPERATOR_MESSAGE', 'MUSHROOM_DISEASE', 'DEVICE_ISSUE'], default: 'OPERATOR_MESSAGE' },
          },
        },
        UserWithRole: {
          type: 'object',
          properties: {
            user_id: { type: 'integer', example: 1 },
            role_id: { type: 'integer', example: 3 },
            role_name: { type: 'string', example: 'Customer' },
            role_description: { type: 'string', nullable: true },
            email: { type: 'string', format: 'email', example: 'user@example.com' },
            full_name: { type: 'string', example: 'Nguyen Van A' },
            phone: { type: 'string', nullable: true, example: '0900000000' },
            address: { type: 'string', nullable: true, example: 'Ho Chi Minh City' },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'], example: 'ACTIVE' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        UserAccountDetail: {
          allOf: [
            { $ref: '#/components/schemas/UserWithRole' },
            {
              type: 'object',
              properties: {
                order_count: { type: 'integer', minimum: 0, example: 12 },
                cultivation_session_count: { type: 'integer', minimum: 0, example: 4 },
              },
            },
          ],
        },
        CreateManagedUserRequest: {
          type: 'object',
          required: ['email', 'password', 'fullName', 'roleId'],
          properties: {
            email: { type: 'string', format: 'email', example: 'staff@example.com' },
            password: { type: 'string', minLength: 8, example: 'password123' },
            fullName: { type: 'string', example: 'Nguyen Van A' },
            roleId: { type: 'integer', minimum: 1, example: 2 },
            phone: { type: 'string', example: '0900000000' },
            address: { type: 'string', example: 'Ho Chi Minh City' },
          },
        },
        UpdateUserProfileRequest: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            fullName: { type: 'string', minLength: 1, example: 'Nguyen Van A' },
            phone: { type: 'string', nullable: true, example: '0900000000' },
            address: { type: 'string', nullable: true, example: 'Ho Chi Minh City' },
            deliveryAddressDetails: {
              type: 'object', nullable: true,
              allOf: [{ $ref: '#/components/schemas/GhnAddressInput' }],
              description: 'Set the default two-level delivery address or send null to clear it.',
            },
          },
        },
        GhnAddressInput: {
          type: 'object',
          required: ['provinceId', 'wardId', 'addressLine'],
          properties: {
            provinceId: { type: 'integer', minimum: 1, example: 1000001 },
            wardId: { type: 'integer', minimum: 1, example: 1003575 },
            addressLine: { type: 'string', minLength: 1, maxLength: 850, example: '15 Đường ABC' },
          },
        },
        AlternateDeliveryAddress: {
          type: 'object',
          allOf: [{ $ref: '#/components/schemas/GhnAddressInput' }],
          properties: {
            recipientPhone: { type: 'string', description: 'Defaults to the profile phone', example: '0901234567' },
          },
        },
        GhnCatalogue: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: { type: 'object', properties: { _id: { type: 'integer' }, name: { type: 'string' } } },
            },
          },
        },
        UpdateUserStatusRequest: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'], example: 'BLOCKED' },
          },
        },
        UpdateUserRoleRequest: {
          type: 'object',
          required: ['roleId'],
          properties: {
            roleId: { type: 'integer', minimum: 1, example: 2 },
          },
        },
        MushroomType: {
          type: 'object',
          properties: {
            mushroom_type_id: { type: 'integer', example: 1 },
            name: { type: 'string', example: 'King Oyster' },
            description: { type: 'string', nullable: true, example: 'Mushroom type for soups and hotpot' },
            growing_days: { type: 'integer', example: 25 },
            price: { type: 'number', format: 'double', example: 120000 },
            image_url: { type: 'string', nullable: true, example: 'https://example.com/image.jpg' },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'ACTIVE' },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateMushroomTypeRequest: {
          type: 'object',
          required: ['name', 'growingDays', 'price'],
          properties: {
            name: { type: 'string', example: 'King Oyster' },
            description: { type: 'string', example: 'Mushroom type for soups and hotpot' },
            growingDays: { type: 'integer', example: 25 },
            price: { type: 'number', example: 120000 },
            imageUrl: { type: 'string', example: 'https://example.com/image.jpg' },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'ACTIVE' },
          },
        },
        UpdateMushroomTypeRequest: {
          type: 'object',
          properties: {
            name: { type: 'string', example: 'King Oyster Premium' },
            description: { type: 'string', example: 'Updated description' },
            growingDays: { type: 'integer', example: 30 },
            price: { type: 'number', example: 150000 },
            imageUrl: { type: 'string', example: 'https://example.com/new-image.jpg' },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'INACTIVE' },
          },
        },
        RentalPackage: {
          type: 'object',
          properties: {
            package_id: { type: 'integer', example: 1 },
            package_name: { type: 'string', example: 'Standard 30-day package' },
            description: { type: 'string', nullable: true, example: 'Includes one cultivation tray' },
            duration_days: { type: 'integer', example: 30 },
            price: { type: 'number', format: 'double', example: 500000 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'ACTIVE' },
          },
        },
        CreateRentalPackageRequest: {
          type: 'object',
          required: ['packageName', 'durationDays', 'price'],
          properties: {
            packageName: { type: 'string', example: 'Standard 30-day package' },
            description: { type: 'string', example: 'Includes one cultivation tray' },
            durationDays: { type: 'integer', example: 30 },
            price: { type: 'number', example: 500000 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'ACTIVE' },
          },
        },
        UpdateRentalPackageRequest: {
          type: 'object',
          properties: {
            packageName: { type: 'string', example: 'Premium 30-day package' },
            description: { type: 'string', example: 'Updated package details' },
            durationDays: { type: 'integer', example: 30 },
            price: { type: 'number', example: 550000 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'], example: 'INACTIVE' },
          },
        },
        CreateCultivationOrderRequest: {
          type: 'object',
          required: ['mushroomTypeId', 'quantity'],
          properties: {
            mushroomTypeId: {
              type: 'integer',
              example: 2,
              description: 'Selected active mushroom type. growing_days 7-9 automatically selects an active 15-day package; 10-15 selects an active 20-day package. Other growing times are unsupported.',
            },
            quantity: {
              type: 'integer',
              minimum: 1,
              example: 3,
              description: 'Number of cultivation trays requested.',
            },
          },
        },
        PayosPaymentResponse: {
          type: 'object',
          required: ['success', 'message', 'data'],
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string', example: 'PayOS payment created successfully' },
            data: {
              type: 'object',
              required: ['paymentId', 'orderCode', 'orderId', 'amount', 'checkoutUrl', 'expiresAt', 'paymentStatus'],
              properties: {
                paymentId: { type: 'integer', example: 34 },
                orderCode: { type: 'integer', example: 34, description: 'PayOS order code' },
                orderId: { type: 'integer', example: 12 },
                amount: { type: 'integer', example: 530000 },
                checkoutUrl: { type: 'string', format: 'uri', example: 'https://pay.payos.vn/web/abc123' },
                qrCode: { type: 'string', nullable: true, example: '000201010212...' },
                expiresAt: { type: 'integer', format: 'int64', example: 1735689600, description: 'Unix timestamp in seconds' },
                paymentStatus: {
                  type: 'string',
                  enum: ['PENDING', 'PAID', 'FAILED', 'REFUNDED', 'CANCELLED'],
                  example: 'PENDING',
                },
              },
            },
          },
        },
        PaymentStatusResponse: {
          type: 'object',
          required: ['success', 'data'],
          properties: {
            success: { type: 'boolean', example: true },
            data: {
              type: 'object',
              required: ['orderId', 'orderStatus', 'paymentStatus', 'paymentCode', 'amount'],
              properties: {
                orderId: { type: 'integer', example: 12 },
                orderStatus: {
                  type: 'string',
                  enum: ['PENDING', 'CONFIRMED', 'PROCESSING', 'COMPLETED', 'CANCELLED'],
                  description: 'Becomes PROCESSING after a successful PayOS payment and cultivation allocation.',
                  example: 'PENDING',
                },
                paymentStatus: {
                  type: 'string',
                  enum: ['UNPAID', 'PENDING', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED'],
                  example: 'PENDING',
                },
                paymentCode: { type: 'string', example: '34', description: 'PayOS order code for the latest payment' },
                amount: { type: 'number', example: 530000 },
              },
            },
          },
        },
        CultivationRoom: {
          type: 'object',
          properties: {
            room_id: { type: 'integer', example: 1 },
            room_code: { type: 'string', example: 'ROOM-01' },
            room_name: { type: 'string', example: 'Growing room 1' },
            description: { type: 'string', nullable: true, example: 'Main cultivation room' },
            capacity: { type: 'integer', example: 20 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'MAINTENANCE'], example: 'ACTIVE' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateCultivationRoomRequest: {
          type: 'object',
          required: ['roomCode', 'roomName'],
          properties: {
            roomCode: { type: 'string', example: 'ROOM-01' },
            roomName: { type: 'string', example: 'Growing room 1' },
            description: { type: 'string', example: 'Main cultivation room' },
            capacity: { type: 'integer', example: 20 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'MAINTENANCE'], example: 'ACTIVE' },
          },
        },
        UpdateCultivationRoomRequest: {
          type: 'object',
          properties: {
            roomCode: { type: 'string', example: 'ROOM-01' },
            roomName: { type: 'string', example: 'Growing room 1' },
            description: { type: 'string', nullable: true },
            capacity: { type: 'integer', example: 24 },
            status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'MAINTENANCE'] },
          },
        },
        CultivationTray: {
          type: 'object',
          properties: {
            tray_id: { type: 'integer', example: 1 },
            room_id: { type: 'integer', example: 1 },
            room_code: { type: 'string', example: 'ROOM-01' },
            room_name: { type: 'string', example: 'Growing room 1' },
            floor_id: { type: 'integer', nullable: true, example: 1 },
            floor_number: { type: 'integer', nullable: true, example: 1 },
            floor_name: { type: 'string', nullable: true, example: 'Floor 1' },
            tray_code: { type: 'string', example: 'TRAY-01' },
            tray_name: { type: 'string', nullable: true, example: 'Rack A, level 1' },
            status: { type: 'string', enum: ['AVAILABLE', 'OCCUPIED', 'MAINTENANCE', 'INACTIVE'], example: 'AVAILABLE' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateCultivationTrayRequest: {
          type: 'object',
          required: ['roomId', 'trayCode'],
          properties: {
            roomId: { type: 'integer', example: 1 },
            floorId: { type: 'integer', nullable: true, example: 1, description: 'Optional floor within the selected room. Trays without a floor cannot start cultivation.' },
            trayCode: { type: 'string', example: 'TRAY-01' },
            trayName: { type: 'string', example: 'Rack A, level 1' },
            status: { type: 'string', enum: ['AVAILABLE', 'OCCUPIED', 'MAINTENANCE', 'INACTIVE'], example: 'AVAILABLE' },
          },
        },
        UpdateCultivationTrayRequest: {
          type: 'object',
          properties: {
            roomId: { type: 'integer', example: 1 },
            floorId: { type: 'integer', nullable: true, example: 1, description: 'Assign a floor in the selected room, or null to unassign it.' },
            trayCode: { type: 'string', example: 'TRAY-01' },
            trayName: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['AVAILABLE', 'OCCUPIED', 'MAINTENANCE', 'INACTIVE'] },
          },
        },
        MushroomCondition: {
          type: 'object',
          properties: {
            condition_id: { type: 'integer', example: 1 },
            mushroom_type_id: { type: 'integer', example: 1 },
            temperature_min: { type: 'number', nullable: true, example: 18 },
            temperature_max: { type: 'number', nullable: true, example: 24 },
            humidity_min: { type: 'number', nullable: true, example: 80 },
            humidity_max: { type: 'number', nullable: true, example: 90 },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        CreateMushroomConditionRequest: {
          type: 'object',
          required: ['mushroomTypeId'],
          properties: {
            mushroomTypeId: { type: 'integer', example: 1 },
            temperatureMin: { type: 'number', nullable: true, example: 18 },
            temperatureMax: { type: 'number', nullable: true, example: 24 },
            humidityMin: { type: 'number', nullable: true, example: 80 },
            humidityMax: { type: 'number', nullable: true, example: 90 },
          },
        },
        UpdateMushroomConditionRequest: {
          type: 'object',
          properties: {
            mushroomTypeId: { type: 'integer', example: 1 },
            temperatureMin: { type: 'number', nullable: true, example: 17 },
            temperatureMax: { type: 'number', nullable: true, example: 25 },
            humidityMin: { type: 'number', nullable: true, example: 75 },
            humidityMax: { type: 'number', nullable: true, example: 88 },
          },
        },
        AuthResponse: {
          type: 'object',
          properties: {
            message: { type: 'string', example: 'Login successful' },
            accessToken: { type: 'string' },
            refreshToken: { type: 'string' },
            tokenType: { type: 'string', example: 'Bearer' },
            expiresIn: { type: 'string', example: '15m' },
            token: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
            user: { $ref: '#/components/schemas/User' },
          },
        },
        Error: {
          type: 'object',
          properties: {
            message: {
              type: 'string',
              example: 'Nấm này đã có condition rồi',
              description: 'Business validation error. Each mushroom type can only have one condition.',
            },
          },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          tags: ['Health'],
          summary: 'Check API health',
          responses: {
            200: {
              description: 'API is healthy',
              content: { 'application/json': { schema: { type: 'object', properties: { status: { type: 'string', example: 'ok' } } } } },
            },
          },
        },
      },
    },
  },
  apis: ['src/routes/*.js'],
};

const specification = swaggerJSDoc(options);
const iot = require('./iot-swagger');
Object.assign(specification.components.schemas, iot.schemas);
Object.assign(specification.paths, iot.paths);
specification.tags.push({ name: 'IoT', description: 'SmartMush telemetry and manual SSR commands' });
module.exports = specification;
const autoMisting = require('./autoMisting-swagger');
Object.assign(specification.components.schemas, autoMisting.schemas);
Object.assign(specification.paths, autoMisting.paths);
specification.tags.push({ name: 'Automatic misting', description: 'Explicit per-floor Save, Start and Stop control' });
