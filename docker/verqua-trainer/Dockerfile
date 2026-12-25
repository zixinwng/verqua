FROM python:3.11-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8090

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY trainer/ ./trainer/

EXPOSE 8090
CMD ["uvicorn", "trainer.worker:app", "--host", "0.0.0.0", "--port", "8090"]
