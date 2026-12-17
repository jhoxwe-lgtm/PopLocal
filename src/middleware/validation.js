import { z } from 'zod';

export function validationMiddleware(schema) {
    return (req, res, next) => {
        const result = schema.safeParse({
            body: req.body,
            query: req.query,
            params: req.params
        });

        if (!result.success) {
            const errors = result.error.flatten().fieldErrors;
            const messages = Object.entries(errors).flatMap(([field, msgs]) =>
                msgs.map(msg => `${field}: ${msg}`)
            );
            return res.status(400).json({
                error: 'Datos inválidos',
                details: messages
            });
        }

        req.validated = result.data;
        next();
    };
}

// Esquemas de validación comunes
export const schemas = {
    register: z.object({
        body: z.object({
            username: z.string().min(3).max(50).regex(/^[a-zA-Z0-9_]+$/),
            email: z.string().email(),
            password: z.string().min(8).max(100)
        })
    }),

    login: z.object({
        body: z.object({
            email: z.string().email(),
            password: z.string().min(1)
        })
    }),

    listUsers: z.object({
        query: z.object({
            limit: z.coerce.number().int().positive().max(100).default(20),
            offset: z.coerce.number().int().nonnegative().default(0)
        })
    }),

    userParams: z.object({
        params: z.object({
            id: z.string().uuid()
        })
    }),

    friendParams: z.object({
        params: z.object({
            friendId: z.string().uuid()
        })
    }),

    sendFriendRequest: z.object({
        params: z.object({
            userId: z.string().uuid()
        })
    }),

    respondFriendRequest: z.object({
        params: z.object({
            id: z.string().uuid()
        })
    }),

    sendMessage: z.object({
        body: z.object({
            receiverId: z.string().uuid(),
            content: z.string().trim().min(1).max(5000),
            clientMessageId: z.string().uuid().optional()
        })
    }),

    getMessages: z.object({
        params: z.object({
            friendId: z.string().uuid()
        }),
        query: z.object({
            limit: z.coerce.number().int().positive().max(100).default(50),
            before: z.string().uuid().optional()
        })
    }),

    searchUsers: z.object({
        query: z.object({
            q: z.string().min(1).max(100),
            limit: z.coerce.number().int().positive().max(50).default(20),
            offset: z.coerce.number().int().nonnegative().default(0)
        })
    }),

    updateProfile: z.object({
        body: z.object({
            username: z.string().min(3).max(50).regex(/^[a-zA-Z0-9_]+$/).optional(),
            avatar_url: z.string().url().max(500).optional().nullable()
        })
    })
};